import { NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase/server"
import { getStoragePath, parseMiniGtSiteSeries } from "@/lib/collection-images"
import {
  MAX_SOURCE_IMAGE_BYTES,
  hashImage,
  prepareImportedImage,
} from "@/lib/import-image-processing"

// Downloading and compressing up to 12 large photos can take a while.
export const maxDuration = 60

const ALLOWED_PRODUCT_HOST = "minigt.tsm-models.com"
const ALLOWED_IMAGE_HOST = "minigt.tsm-models.com"
const MAX_IMAGES = 12
const MIN_IMAGE_BYTES = 80 * 1024
const STORAGE_BUCKET = process.env.SUPABASE_IMAGE_BUCKET || "diecast-images"
const IMPORT_RATE_LIMIT_WINDOW_MS = 60 * 1000
const IMPORT_RATE_LIMIT_MAX = 5
const importRateLimitMap = new Map<string, number[]>()
const ACCEPTED_IMAGE_PATH_PATTERNS = [
  "/upload/mini_gt/products_gif/product_pic_big/",
  "/upload/picfile/",
  "/upload/picfile_list/",
  "/upload/mini_gt/products_gif/product_pic_list/",
]

function isAllowedProductUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return (
      parsed.protocol === "https:" &&
      parsed.hostname === ALLOWED_PRODUCT_HOST &&
      parsed.pathname === "/index.php" &&
      parsed.searchParams.get("action") === "product-detail" &&
      !!parsed.searchParams.get("id")?.match(/^\d+$/)
    )
  } catch {
    return false
  }
}

function resolveImageUrl(src: string): string | null {
  try {
    const absolute = new URL(src, `https://${ALLOWED_IMAGE_HOST}`)
    if (absolute.hostname !== ALLOWED_IMAGE_HOST) return null
    if (!/\.(?:png|jpe?g|webp)$/i.test(absolute.pathname)) return null
    return absolute.toString()
  } catch {
    return null
  }
}

const SITE_BLOCKED_MESSAGE =
  "The Mini GT site is temporarily blocking automated requests. Wait a while and try once more, or upload the photos manually."

/** The site's firewall answers with a JavaScript challenge page instead of content. */
function isBlockPage(body: string): boolean {
  return body.includes("sucuri_cloudproxy_js") || body.includes("You are being redirected...")
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

type DownloadResult = { image: Buffer } | { reason: string }

async function downloadImage(imageUrl: string): Promise<DownloadResult> {
  let response: Response
  try {
    response = await fetch(imageUrl, {
      method: "GET",
      headers: { "User-Agent": "diecast-expense-tracker/1.0" },
      cache: "no-store",
    })
  } catch {
    return { reason: "download failed" }
  }

  const contentType = response.headers.get("content-type") || ""
  if (contentType.startsWith("text/html") && isBlockPage(await response.text())) {
    return { reason: "blocked by the Mini GT site" }
  }
  if (!response.ok) return { reason: `download failed (HTTP ${response.status})` }
  if (!contentType.startsWith("image/")) return { reason: "not an image file" }

  const declaredBytes = Number(response.headers.get("content-length") || 0)
  if (declaredBytes > MAX_SOURCE_IMAGE_BYTES) {
    return { reason: `too large (${formatMegabytes(declaredBytes)})` }
  }

  let image: Buffer
  try {
    image = Buffer.from(await response.arrayBuffer())
  } catch {
    return { reason: "download failed" }
  }
  if (image.byteLength > MAX_SOURCE_IMAGE_BYTES) {
    return { reason: `too large (${formatMegabytes(image.byteLength)})` }
  }
  if (image.byteLength < MIN_IMAGE_BYTES) {
    return { reason: `too small (${Math.round(image.byteLength / 1024)}KB)` }
  }
  return { image }
}

function isAcceptedImagePath(imageUrl: string): boolean {
  const pathname = new URL(imageUrl).pathname.toLowerCase()
  return ACCEPTED_IMAGE_PATH_PATTERNS.some((pattern) => pathname.includes(pattern))
}

function getImagePathPriority(imageUrl: string): number {
  const pathname = new URL(imageUrl).pathname.toLowerCase()
  if (pathname.includes("/upload/picfile/")) return 0
  if (pathname.includes("/upload/mini_gt/products_gif/product_pic_big/")) return 1
  if (pathname.includes("/upload/picfile_list/")) return 2
  if (pathname.includes("/upload/mini_gt/products_gif/product_pic_list/")) return 3
  return 99
}

function createOrderedImageCandidates(urls: string[]) {
  const firstSeenOrder = new Map<string, number>()
  urls.forEach((url, index) => {
    if (!firstSeenOrder.has(url)) {
      firstSeenOrder.set(url, index)
    }
  })

  return Array.from(firstSeenOrder.entries())
    .map(([url, index]) => ({
      url,
      index,
      priority: getImagePathPriority(url),
    }))
    .sort((a, b) => {
      const priorityDiff = a.priority - b.priority
      if (priorityDiff !== 0) return priorityDiff
      return a.index - b.index
    })
    .map((entry) => entry.url)
}

function extractPrimaryProductSection(html: string): string {
  const sectionCutMarkers = [
    "<h5>Related Products</h5>",
    "class=\"related_pro",
    "<!-- 相關產品 -->",
  ]

  const firstCutIndex = sectionCutMarkers
    .map((marker) => html.indexOf(marker))
    .filter((index) => index >= 0)
    .reduce<number | null>((earliest, index) => {
      if (earliest === null) return index
      return Math.min(earliest, index)
    }, null)

  if (firstCutIndex === null) return html
  return html.slice(0, firstCutIndex)
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createServerSupabaseClient()
    const {
      data: { session },
    } = await supabase.auth.getSession()

    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const rateLimitKey = session.user.id
    const now = Date.now()
    const recentRequests = (importRateLimitMap.get(rateLimitKey) || []).filter(
      (timestamp) => now - timestamp < IMPORT_RATE_LIMIT_WINDOW_MS
    )

    if (recentRequests.length >= IMPORT_RATE_LIMIT_MAX) {
      return NextResponse.json(
        { error: "Too many import requests. Please wait a minute." },
        { status: 429 }
      )
    }

    importRateLimitMap.set(rateLimitKey, [...recentRequests, now])

    const origin = request.headers.get("origin")
    const host = request.headers.get("host")
    if (origin && host && !origin.includes(host)) {
      return NextResponse.json({ error: "Invalid request origin" }, { status: 403 })
    }

    const body = await request.json()
    const productUrl = String(body?.productUrl || "").trim()
    const rawSeries = String(body?.series || "").trim()

    const parsedSeries = parseMiniGtSiteSeries(rawSeries)
    if (!parsedSeries) {
      return NextResponse.json(
        { error: "Series must be like MGT00009, MGTS0026 or KHMG273" },
        { status: 400 }
      )
    }
    const { series: safeSeries, brandSlug, imageUrlPrefix } = parsedSeries

    if (!isAllowedProductUrl(productUrl)) {
      return NextResponse.json(
        { error: "Only official Mini GT product-detail URLs are allowed" },
        { status: 400 }
      )
    }

    const productResponse = await fetch(productUrl, {
      method: "GET",
      headers: { "User-Agent": "diecast-expense-tracker/1.0" },
      cache: "no-store",
    })

    const html = await productResponse.text()
    if (isBlockPage(html)) {
      return NextResponse.json({ error: SITE_BLOCKED_MESSAGE }, { status: 502 })
    }
    if (!productResponse.ok) {
      return NextResponse.json(
        { error: `Failed to fetch product page (HTTP ${productResponse.status})` },
        { status: 502 }
      )
    }

    const primaryHtml = extractPrimaryProductSection(html)

    const srcMatches = [...primaryHtml.matchAll(/src=["']([^"']+)["']/gi)]
    const srcBasedUrls = srcMatches
      .map((match) => match[1])
      .map(resolveImageUrl)
      .filter((url): url is string => !!url)
      .filter(isAcceptedImagePath)

    const directAbsoluteMatches = [
      ...primaryHtml.matchAll(
        /https:\/\/minigt\.tsm-models\.com\/upload\/[^\s"'?#]+\.(?:png|jpe?g|webp)/gi
      )
    ]
    const directRelativeMatches = [
      ...primaryHtml.matchAll(
        /(?:^|["'\s])(upload\/[^\s"'?#]+\.(?:png|jpe?g|webp))(?:$|["'\s])/gi
      )
    ]
    const directPatternUrls = [...directAbsoluteMatches, ...directRelativeMatches]
      .map((match) => match[1] || match[0])
      .map(resolveImageUrl)
      .filter((url): url is string => !!url)
      .filter(isAcceptedImagePath)

    const prioritizedImageUrls = createOrderedImageCandidates([...srcBasedUrls, ...directPatternUrls]).slice(0, MAX_IMAGES)

    const uniqueImageUrls = prioritizedImageUrls
    if (uniqueImageUrls.length === 0) {
      return NextResponse.json({ error: "No valid product images found" }, { status: 404 })
    }

    const savedUrls: string[] = []
    const rejected: string[] = []
    const seenHashes = new Set<string>()
    let duplicateCount = 0

    // File numbers follow the position on the product page, so importing the
    // same product again fills in missing photos instead of shifting them.
    for (let index = 0; index < uniqueImageUrls.length; index += 1) {
      const label = `Image ${index + 1}`
      const download = await downloadImage(uniqueImageUrls[index])
      if ("reason" in download) {
        rejected.push(`${label}: ${download.reason}`)
        continue
      }

      const hash = hashImage(download.image)
      if (seenHashes.has(hash)) {
        duplicateCount += 1
        continue
      }

      let prepared: Buffer
      try {
        prepared = await prepareImportedImage(download.image)
      } catch (error) {
        console.error("Mini GT image processing failed:", error)
        rejected.push(`${label}: could not be processed`)
        continue
      }

      const fileName = `${index + 1}.jpg`
      const storagePath = getStoragePath(brandSlug, safeSeries, fileName)
      const { error: uploadError } = await supabase.storage
        .from(STORAGE_BUCKET)
        .upload(storagePath, new Uint8Array(prepared), {
          contentType: "image/jpeg",
          upsert: true,
          cacheControl: "3600",
        })

      if (uploadError) {
        console.error("Mini GT image upload failed:", uploadError)
        rejected.push(`${label}: storage rejected it (${uploadError.message})`)
        continue
      }
      // Only after a successful save, so a later copy can stand in for a failed one.
      seenHashes.add(hash)
      savedUrls.push(`${imageUrlPrefix}${fileName}`)
    }

    if (savedUrls.length === 0) {
      return NextResponse.json(
        { error: `No images imported. ${rejected.join("; ")}`, rejected },
        { status: 422 }
      )
    }

    const { data: collection, error: collectionError } = await supabase
      .from("tbl_collection")
      .select("id, remark, item_no")
      .ilike("item_no", `${safeSeries}%`)
      .limit(1)
      .maybeSingle()

    if (collectionError) {
      return NextResponse.json({ error: "Failed to find collection by series" }, { status: 500 })
    }

    if (collection?.id) {
      const existingRemark: string = collection.remark || ""
      const existingLines = existingRemark
        .split("\n")
        .map((line: string) => line.trim())
        .filter(Boolean)
      const mergedLines = [...new Set([...existingLines, ...savedUrls])]
      const mergedRemark = mergedLines.join("\n")

      const { error: updateError } = await supabase
        .from("tbl_collection")
        .update({
          remark: mergedRemark,
          updated_at: Math.floor(Date.now() / 1000),
        })
        .eq("id", collection.id)

      if (updateError) {
        return NextResponse.json({ error: "Images saved but failed to update collection remark" }, { status: 500 })
      }
    }

    return NextResponse.json({
      success: true,
      series: safeSeries,
      importedCount: savedUrls.length,
      imageUrls: savedUrls,
      duplicateCount,
      rejected,
    })
  } catch (error) {
    console.error("Mini GT import error:", error)
    return NextResponse.json({ error: "Unexpected import failure" }, { status: 500 })
  }
}

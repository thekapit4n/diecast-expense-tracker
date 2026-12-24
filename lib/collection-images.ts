export const STORAGE_BUCKET = process.env.SUPABASE_IMAGE_BUCKET || "diecast-images"
export const MAX_UPLOAD_IMAGES = 12
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024
export const MIN_UPLOAD_IMAGE_BYTES = 1024
export const DEFAULT_CATALOG_IMAGE_SLOTS = 5

// Mini GT item numbers: regular releases (MGT00009) and sets/specials that
// carry a letter in the 4th slot (MGTS0026).
const MINI_GT_SERIES_SOURCE = "MGT[A-Z0-9]\\d{4}"
const MINI_GT_SERIES_EXACT = new RegExp(`^${MINI_GT_SERIES_SOURCE}$`, "i")
const MINI_GT_SERIES_SEARCH = new RegExp(MINI_GT_SERIES_SOURCE)

export function isMiniGtSeries(value: string): boolean {
  return MINI_GT_SERIES_EXACT.test(value)
}

export function extractMiniGtSeries(itemNo: string): string | null {
  return itemNo.trim().toUpperCase().match(MINI_GT_SERIES_SEARCH)?.[0] ?? null
}

// Kaido House x Mini GT item numbers (KHMG273). Sold on the Mini GT site, but
// catalogued under the "Kaido House" brand with its own storage folder.
export const KAIDO_HOUSE_BRAND_SLUG = "kaido-house"
const KAIDO_HOUSE_SERIES_SOURCE = "KHMG\\d{3}"
const KAIDO_HOUSE_SERIES_EXACT = new RegExp(`^${KAIDO_HOUSE_SERIES_SOURCE}$`)
const KAIDO_HOUSE_SERIES_SEARCH = new RegExp(`${KAIDO_HOUSE_SERIES_SOURCE}(?!\\d)`)

export interface MiniGtSiteSeries {
  series: string
  /** URL prefix (with trailing slash) recorded in the collection remark. */
  imageUrlPrefix: string
  brandSlug: string
}

function toMiniGtSiteSeries(series: string): MiniGtSiteSeries {
  return KAIDO_HOUSE_SERIES_EXACT.test(series)
    ? {
        series,
        brandSlug: KAIDO_HOUSE_BRAND_SLUG,
        imageUrlPrefix: `/api/catalog/image/${KAIDO_HOUSE_BRAND_SLUG}/${series}/`,
      }
    : { series, brandSlug: "mini-gt", imageUrlPrefix: `/api/mini-gt/image/${series}/` }
}

/** Validates a series importable from the Mini GT site: MGT00009, MGTS0026 or KHMG273. */
export function parseMiniGtSiteSeries(value: string): MiniGtSiteSeries | null {
  const series = value.trim().toUpperCase()
  if (!isMiniGtSeries(series) && !KAIDO_HOUSE_SERIES_EXACT.test(series)) return null
  return toMiniGtSiteSeries(series)
}

/** Finds a Mini GT site series inside a longer item number. */
export function extractMiniGtSiteSeries(itemNo: string): MiniGtSiteSeries | null {
  const series =
    extractMiniGtSeries(itemNo) ??
    itemNo.trim().toUpperCase().match(KAIDO_HOUSE_SERIES_SEARCH)?.[0]
  return series ? toMiniGtSiteSeries(series) : null
}

const ACCEPTED_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".gif"] as const

export function slugifyBrandName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

export function getBrandStorageSlug(brandName: string): string {
  const normalizedBrand = brandName.trim().toLowerCase()
  if (normalizedBrand.includes("mini gt")) {
    return "mini-gt"
  }
  return slugifyBrandName(brandName)
}

export function sanitizeFolderKey(itemNo: string, brandName: string): string | null {
  const normalized = itemNo.trim().toUpperCase()
  if (!normalized) return null

  const isMiniGt = brandName.trim().toLowerCase().includes("mini gt")
  if (isMiniGt) {
    return extractMiniGtSeries(normalized)
  }

  const cleaned = normalized
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

  if (!cleaned || cleaned.length > 64) return null
  if (!/^[A-Z0-9][A-Z0-9-]{0,63}$/.test(cleaned)) return null
  return cleaned
}

export function sanitizeFolderKeyFromName(collectionName: string): string | null {
  const cleaned = collectionName
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

  if (!cleaned || cleaned.length > 64) return null
  if (!/^[A-Z0-9][A-Z0-9-]{0,63}$/.test(cleaned)) return null
  return cleaned
}

export function resolveFolderKey(options: {
  itemNo?: string | null
  collectionName?: string | null
  brandName: string
}): { folderKey: string; source: "item_no" | "name" } | null {
  const itemKey = options.itemNo?.trim()
    ? sanitizeFolderKey(options.itemNo, options.brandName)
    : null
  if (itemKey) {
    return { folderKey: itemKey, source: "item_no" }
  }

  const nameKey = options.collectionName?.trim()
    ? sanitizeFolderKeyFromName(options.collectionName)
    : null
  if (nameKey) {
    return { folderKey: nameKey, source: "name" }
  }

  return null
}

export function isSafeBrandSlug(brandSlug: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(brandSlug)
}

export function isSafeFolderKey(folderKey: string, brandSlug: string): boolean {
  if (brandSlug === "mini-gt" && isMiniGtSeries(folderKey)) {
    return true
  }
  return /^[A-Z0-9][A-Z0-9-]{0,63}$/.test(folderKey)
}

export function isSafeFileName(fileName: string): boolean {
  return /^\d+\.(jpg|jpeg|png|webp|gif)$/i.test(fileName)
}

export function getStoragePath(
  brandSlug: string,
  folderKey: string,
  fileName: string,
  isChase: boolean = false
): string {
  const safeFolderKey = brandSlug === "mini-gt" ? folderKey.toUpperCase() : folderKey
  const variantSegment = isChase ? "/chase" : ""
  return `${brandSlug}/${safeFolderKey}${variantSegment}/${fileName.toLowerCase()}`
}

export function buildCatalogImageUrl(
  brandSlug: string,
  folderKey: string,
  fileName: string,
  isChase: boolean = false
): string {
  const safeFolderKey = brandSlug === "mini-gt" ? folderKey.toUpperCase() : folderKey
  const variantSegment = isChase ? "/chase" : ""
  return `/api/catalog/image/${brandSlug}/${safeFolderKey}${variantSegment}/${fileName.toLowerCase()}`
}

export function stripImageCacheVersion(url: string): string {
  const [path, query = ""] = url.split("?", 2)
  if (!query) return path

  const params = query
    .split("&")
    .filter((part) => part && !part.startsWith("v="))
  return params.length > 0 ? `${path}?${params.join("&")}` : path
}

/**
 * Append a stable cache-bust token. Re-use the same version until images change
 * so browsers can still cache responses between visits.
 */
export function appendImageCacheVersion(url: string, version: number | string | null | undefined): string {
  if (version == null || version === "") return url
  const base = stripImageCacheVersion(url)
  const separator = base.includes("?") ? "&" : "?"
  return `${base}${separator}v=${version}`
}

export function extractRemarkImageUrls(remark: string | null): string[] {
  if (!remark) return []
  const matches = remark.match(
    /(https?:\/\/[^\s]+\.(?:jpg|jpeg|png|webp|gif)|\/api\/[^\s]+\.(?:jpg|jpeg|png|webp|gif))/gi
  )
  if (!matches) return []

  /* Chase photos land in the same shared `remark` text as the normal
   * variant's URLs — never surface them for the normal tile. */
  return matches
    .filter((url) => !/\/chase\//i.test(url))
    .map((url) => url.replace(/^\/api\/mini-gt\/image\//, "/api/catalog/image/"))
}

export function getMiniGtSeriesImageUrls(
  itemNo: string | null,
  maxSlots: number = DEFAULT_CATALOG_IMAGE_SLOTS
): string[] {
  if (!itemNo) return []
  const series = extractMiniGtSeries(itemNo)
  if (!series) return []

  return Array.from({ length: maxSlots }, (_, index) =>
    `/api/catalog/image/${series}/${index + 1}.jpg`
  )
}

export function hasCatalogImages(options: {
  brandName: string
  itemNo: string | null
  collectionName?: string | null
  remark: string | null
}): boolean {
  if (extractRemarkImageUrls(options.remark).length > 0) {
    return true
  }

  const isMiniGt = options.brandName.trim().toLowerCase().includes("mini gt")
  if (isMiniGt && options.itemNo) {
    if (extractMiniGtSeries(options.itemNo)) {
      return true
    }
  }

  return false
}

export function buildCatalogSearchTerm(itemNo: string | null, collectionName: string): string {
  const normalizedItemNo = itemNo?.trim()
  if (normalizedItemNo) return normalizedItemNo
  return collectionName.trim()
}

/**
 * Probable catalog image URLs from Supabase storage layout (item no or model name folder).
 */
export function getBrandStorageImageUrls(
  brandName: string,
  itemNo: string | null,
  collectionName: string | null,
  maxSlots: number = DEFAULT_CATALOG_IMAGE_SLOTS,
  isChase: boolean = false
): string[] {
  const resolved = resolveFolderKey({
    itemNo,
    collectionName,
    brandName,
  })
  if (!resolved) return []

  const brandSlug = getBrandStorageSlug(brandName)
  return Array.from({ length: maxSlots }, (_, index) =>
    buildCatalogImageUrl(brandSlug, resolved.folderKey, `${index + 1}.jpg`, isChase)
  )
}

export function mergeCatalogImageUrls(...groups: string[][]): string[] {
  return [...new Set(groups.flat())]
}

export function buildCatalogItemImageUrls(options: {
  remark: string | null
  brandName: string
  itemNo: string | null
  collectionName: string
  imageVersion?: number | null
  isChase?: boolean
}): string[] {
  /* Chase-variant photos differ from the normal release despite sharing the
   * same item code, so a chase tile only ever pulls from its dedicated
   * `chase/` subfolder — it never falls back to normal-release photos,
   * since chase and normal are shown as separate catalog tiles. */
  const urls = options.isChase
    ? getBrandStorageImageUrls(
        options.brandName,
        options.itemNo,
        options.collectionName,
        DEFAULT_CATALOG_IMAGE_SLOTS,
        true
      )
    : mergeCatalogImageUrls(
        extractRemarkImageUrls(options.remark),
        getBrandStorageImageUrls(options.brandName, options.itemNo, options.collectionName),
        getMiniGtSeriesImageUrls(options.itemNo)
      )

  if (options.imageVersion == null) {
    return urls
  }

  return urls.map((url) => appendImageCacheVersion(url, options.imageVersion))
}

export function getMimeType(fileName: string): string {
  const lower = fileName.toLowerCase()
  if (lower.endsWith(".png")) return "image/png"
  if (lower.endsWith(".webp")) return "image/webp"
  if (lower.endsWith(".gif")) return "image/gif"
  return "image/jpeg"
}

export function getExtensionFromMimeType(contentType: string): string {
  const normalized = contentType.toLowerCase()
  if (normalized.includes("png")) return ".png"
  if (normalized.includes("webp")) return ".webp"
  if (normalized.includes("gif")) return ".gif"
  return ".jpg"
}

export function getExtensionFromFileName(fileName: string): string | null {
  const ext = fileName.slice(fileName.lastIndexOf(".")).toLowerCase()
  return ACCEPTED_EXTENSIONS.includes(ext as (typeof ACCEPTED_EXTENSIONS)[number]) ? ext : null
}

export function mergeRemarkImageUrls(existingRemark: string | null, newUrls: string[]): string {
  const existingLines = (existingRemark || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
  return [...new Set([...existingLines, ...newUrls])].join("\n")
}

export function getNextImageIndex(
  remark: string | null,
  brandSlug: string,
  folderKey: string,
  isChase: boolean = false
): number {
  const prefixes = isChase
    ? [`/api/catalog/image/${brandSlug}/${folderKey}/chase/`]
    : [
        `/api/catalog/image/${brandSlug}/${folderKey}/`,
        `/api/catalog/image/${folderKey}/`,
        `/api/mini-gt/image/${folderKey}/`,
      ]

  const indices = (remark || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      const prefix = prefixes.find((candidate) => line.includes(candidate))
      if (!prefix) return []
      const fileSegment = line.slice(line.indexOf(prefix) + prefix.length).split(/[?#\s]/)[0]
      const match = fileSegment.match(/^(\d+)\./i)
      return match ? [Number.parseInt(match[1], 10)] : []
    })

  if (indices.length === 0) return 1
  return Math.max(...indices) + 1
}

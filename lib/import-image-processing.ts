import { createHash } from "crypto"
import sharp from "sharp"

/** Largest original we are willing to download before shrinking it. */
export const MAX_SOURCE_IMAGE_BYTES = 30 * 1024 * 1024
/** Storage rejects files somewhere above 2 MB, so stay safely below that. */
export const MAX_STORED_IMAGE_BYTES = 1.8 * 1024 * 1024

const COMPRESSION_STEPS = [
  { maxEdge: 2000, quality: 82 },
  { maxEdge: 1600, quality: 76 },
  { maxEdge: 1200, quality: 70 },
]

export function hashImage(image: Buffer): string {
  return createHash("sha256").update(image).digest("hex")
}

/**
 * Returns a JPEG small enough to store. JPEGs already within the limit are kept
 * untouched. Throws when the data is not a readable image.
 */
export async function prepareImportedImage(source: Buffer): Promise<Buffer> {
  const { format } = await sharp(source).metadata()
  if (format === "jpeg" && source.byteLength <= MAX_STORED_IMAGE_BYTES) {
    return source
  }

  for (const { maxEdge, quality } of COMPRESSION_STEPS) {
    const output = await sharp(source)
      .rotate()
      .resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer()
    if (output.byteLength <= MAX_STORED_IMAGE_BYTES) return output
  }

  throw new Error("Image is still too large after compression")
}

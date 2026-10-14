export const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/avif,image/bmp,image/x-ms-bmp'
export const PHOTO_MAX_INPUT_BYTES = 10 * 1024 * 1024
export const PHOTO_MAX_DATA_URL_LENGTH = 500_000
const MAX_PHOTO_PIXELS = 40_000_000
const MAX_PHOTO_EDGE = 1200

/** Validate a local raster photo before asking the browser to decode it. */
export async function validatePhotoFile(file: File): Promise<void> {
  if (!file.size) throw new Error('This file is empty. Choose another equipment photo.')
  if (file.size > PHOTO_MAX_INPUT_BYTES) throw new Error('This photo is too large. Choose an image of 10 MB or less.')
  if (/\.(heic|heif|svg)$/i.test(file.name) || /heic|heif|svg/.test(file.type)) throw new Error('Convert HEIC, HEIF, or SVG files to JPG, PNG, or WebP before uploading.')
  if (!PHOTO_ACCEPT.split(',').includes(file.type)) throw new Error('Choose a JPG, PNG, WebP, GIF, AVIF, or BMP photo. Other file types are not supported.')
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const isJpeg = header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff
  const isPng = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => header[index] === byte)
  const isWebp = String.fromCharCode(...header.slice(0, 4)) === 'RIFF' && String.fromCharCode(...header.slice(8, 12)) === 'WEBP'
  const isGif = /^GIF8[79]a$/.test(String.fromCharCode(...header.slice(0, 6)))
  const isAvif = String.fromCharCode(...header.slice(4, 8)) === 'ftyp' && /^avi[fs]$/.test(String.fromCharCode(...header.slice(8, 12)))
  const isBmp = header[0] === 0x42 && header[1] === 0x4d
  if (!(file.type === 'image/jpeg' && isJpeg) && !(file.type === 'image/png' && isPng) && !(file.type === 'image/webp' && isWebp) && !(file.type === 'image/gif' && isGif) && !(file.type === 'image/avif' && isAvif) && !(['image/bmp', 'image/x-ms-bmp'].includes(file.type) && isBmp)) {
    throw new Error('This file does not contain a valid supported photo. Choose another image.')
  }
}

/** Preserve aspect ratio without enlarging small photos. */
export function fitPhotoDimensions(width: number, height: number, maxEdge = MAX_PHOTO_EDGE) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) throw new Error('The photo has invalid dimensions. Choose another image.')
  if (width * height > MAX_PHOTO_PIXELS) throw new Error('This photo has too many pixels. Choose an image of 40 megapixels or less.')
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

type DecodedPhoto = { image: CanvasImageSource; width: number; height: number; close: () => void }

async function decodePhoto(file: File): Promise<DecodedPhoto> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() }
    } catch { /* Some browsers decode a raster format only through an image element. */ }
  }
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    return { image, width: image.naturalWidth, height: image.naturalHeight, close: () => URL.revokeObjectURL(url) }
  } catch {
    URL.revokeObjectURL(url)
    throw new Error('This photo could not be opened. It may be damaged or unsupported. Try another JPG, PNG, or WebP image.')
  }
}

function encodeJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob?.type === 'image/jpeg') resolve(blob)
    else reject(new Error('Your browser could not prepare this photo. Try a smaller image or another browser.'))
  }, 'image/jpeg', quality))
}

function blobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('The photo could not be read. Please try again.'))
    reader.onerror = () => reject(new Error('The photo could not be read. Please try again.'))
    reader.onabort = () => reject(new Error('Photo processing was interrupted. Please try again.'))
    reader.readAsDataURL(blob)
  })
}

/** Strip metadata and normalize a browser upload to a compact, aspect-preserving JPEG. */
export async function normalizeEquipmentPhoto(file: File): Promise<string> {
  await validatePhotoFile(file)
  const source = await decodePhoto(file)
  const canvas = document.createElement('canvas')
  try {
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Your browser cannot process photos. Try another browser.')
    for (const maxEdge of [MAX_PHOTO_EDGE, 960, 768, 600]) {
      const size = fitPhotoDimensions(source.width, source.height, maxEdge)
      canvas.width = size.width
      canvas.height = size.height
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, size.width, size.height)
      context.drawImage(source.image, 0, 0, size.width, size.height)
      for (const quality of [0.82, 0.68, 0.52]) {
        const blob = await encodeJpeg(canvas, quality)
        if (Math.ceil(blob.size / 3) * 4 + 'data:image/jpeg;base64,'.length > PHOTO_MAX_DATA_URL_LENGTH) continue
        const result = await blobDataUrl(blob)
        if (result.length <= PHOTO_MAX_DATA_URL_LENGTH) return result
      }
    }
    throw new Error('This photo could not be reduced enough for the demo. Choose a simpler or smaller image.')
  } finally {
    source.close()
    canvas.width = 0
    canvas.height = 0
  }
}

import { describe, expect, it } from 'vitest'
import { fitPhotoDimensions, PHOTO_MAX_INPUT_BYTES, validatePhotoFile } from './photo'

describe('equipment photo validation', () => {
  it('accepts the supported raster signatures before browser decoding', async () => {
    const samples = [
      { type: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
      { type: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
      { type: 'image/webp', bytes: [...'RIFF0000WEBP'].map((letter) => letter.charCodeAt(0)) },
      { type: 'image/gif', bytes: [...'GIF89a'].map((letter) => letter.charCodeAt(0)) },
      { type: 'image/avif', bytes: [...'0000ftypavif'].map((letter) => letter.charCodeAt(0)) },
      { type: 'image/bmp', bytes: [0x42, 0x4d] },
    ]
    for (const sample of samples) {
      await expect(validatePhotoFile(new File([new Uint8Array(sample.bytes)], 'equipment', { type: sample.type }))).resolves.toBeUndefined()
    }
  })

  it('rejects misleading file types, empty files, and unsupported conversions', async () => {
    await expect(validatePhotoFile(new File(['<svg></svg>'], 'fake.jpg', { type: 'image/jpeg' }))).rejects.toThrow('valid supported photo')
    await expect(validatePhotoFile(new File([], 'empty.png', { type: 'image/png' }))).rejects.toThrow('empty')
    await expect(validatePhotoFile(new File(['photo'], 'camera.heic', { type: 'image/heic' }))).rejects.toThrow('Convert HEIC')
    await expect(validatePhotoFile(new File(['text'], 'notes.txt', { type: 'text/plain' }))).rejects.toThrow('Other file types')
  })

  it('rejects large files before reading or decoding them', async () => {
    await expect(validatePhotoFile({ size: PHOTO_MAX_INPUT_BYTES + 1 } as File)).rejects.toThrow('10 MB or less')
  })
})

describe('photo resize dimensions', () => {
  it('keeps both landscape and portrait aspect ratios', () => {
    expect(fitPhotoDimensions(4000, 3000)).toEqual({ width: 1200, height: 900 })
    expect(fitPhotoDimensions(3000, 4000)).toEqual({ width: 900, height: 1200 })
  })

  it('does not enlarge an already small photo', () => {
    expect(fitPhotoDimensions(640, 480)).toEqual({ width: 640, height: 480 })
  })

  it('rejects invalid sizes and oversized decoded images', () => {
    expect(() => fitPhotoDimensions(0, 500)).toThrow('invalid dimensions')
    expect(() => fitPhotoDimensions(Number.NaN, 500)).toThrow('invalid dimensions')
    expect(() => fitPhotoDimensions(9000, 6000)).toThrow('40 megapixels')
  })
})

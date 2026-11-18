import { Readable } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import { describe, expect, it } from 'vitest'
import { MAX_BODY_BYTES, photoPayload, readJson } from './http'

function jsonRequest(value: unknown, contentType = 'application/json') {
  return Object.assign(Readable.from([]), { headers: { 'content-type': contentType }, body: value }) as IncomingMessage & { body?: unknown }
}

describe('request body and equipment photo boundaries', () => {
  it('rejects malformed JSON, non-object bodies and incorrect content types', async () => {
    await expect(readJson(jsonRequest('{broken'))).rejects.toMatchObject({ status: 400 })
    for (const value of [null, [], '42', '"text"']) await expect(readJson(jsonRequest(value))).rejects.toMatchObject({ status: 400 })
    await expect(readJson(jsonRequest({}, 'text/plain'))).rejects.toMatchObject({ status: 415 })
    // Vercel's lazily parsed req.body throws on malformed JSON.
    const vercelBroken = Object.defineProperty(Object.assign(Readable.from([]), { headers: { 'content-type': 'application/json' } }), 'body', { get() { throw new SyntaxError('Unexpected end of JSON input') } }) as IncomingMessage & { body?: unknown }
    await expect(readJson(vercelBroken)).rejects.toMatchObject({ status: 400, message: 'The request contains invalid JSON.' })
  })

  it('enforces the payload limit for both parsed and streamed request bodies', async () => {
    await expect(readJson(jsonRequest({ photo: 'x'.repeat(MAX_BODY_BYTES) }))).rejects.toMatchObject({ status: 413 })
    const streamed = Object.assign(Readable.from([Buffer.alloc(MAX_BODY_BYTES / 2, 32), Buffer.alloc(MAX_BODY_BYTES / 2 + 1, 32)]), { headers: { 'content-type': 'application/json' } }) as IncomingMessage
    await expect(readJson(streamed)).rejects.toMatchObject({ status: 413 })
  })

  it('allows keeping only the photo URL belonging to the submitted asset ID', () => {
    expect(photoPayload({ id: 'V313/001', photoDataUrl: '/api/photos/V313%2F001' })).toEqual({ action: 'keep', data: null })
    expect(() => photoPayload({ id: 'V313-001', photoDataUrl: '/api/photos/V313-OTHER' })).toThrow('does not belong')
  })

  it('rejects remote URLs, executable formats and falsely labeled image bytes', () => {
    for (const photoDataUrl of ['https://attacker.example/photo.jpg', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'data:image/jpeg;base64,SGVsbG8=']) {
      expect(() => photoPayload({ id: 'V313-001', photoDataUrl })).toThrow()
    }
  })

  it('keeps explicit remove and verified JPEG upload actions distinct', () => {
    expect(photoPayload({ id: 'V313-001', photoDataUrl: '' })).toEqual({ action: 'remove', data: null })
    const photoDataUrl = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 224, 0, 0]).toString('base64')}`
    expect(photoPayload({ id: 'V313-001', photoDataUrl })).toEqual({ action: 'replace', data: photoDataUrl })
  })
})

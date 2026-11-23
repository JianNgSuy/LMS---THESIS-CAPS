import type { IncomingMessage, ServerResponse } from 'node:http'
export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public dbCode?: string) { super(message) }
}
export const TERMINAL_COOKIE = 'lms_terminal'
export const MAX_BODY_BYTES = 750_000
export function cookieToken(req: IncomingMessage): string {
  const raw = (req.headers.cookie ?? '').split(';').find(part => part.trim().startsWith(`${TERMINAL_COOKIE}=`))
  const token = raw?.trim().slice(TERMINAL_COOKIE.length + 1) ?? ''
  return /^[a-f0-9]{64}$/.test(token) ? token : ''
}
export function setTerminalCookie(req: IncomingMessage, res: ServerResponse, token: string) {
  const secure = process.env.VERCEL === '1' || req.headers['x-forwarded-proto'] === 'https'
  res.setHeader('Set-Cookie', `${TERMINAL_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}${token ? '' : '; Max-Age=0'}`)
}
export function checkOrigin(req: IncomingMessage) {
  const origin = req.headers.origin
  if (!origin || !req.headers.host) throw new ApiError(403, 'Open this action from the laboratory website.', 'BAD_ORIGIN')
  try {
    const url = new URL(origin)
    if (!['http:', 'https:'].includes(url.protocol) || url.host !== req.headers.host) throw new Error('Origin mismatch')
  } catch { throw new ApiError(403, 'This request is from a different website.', 'BAD_ORIGIN') }
}
export async function readJson(req: IncomingMessage & { body?: unknown }): Promise<Record<string, unknown>> {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new ApiError(415, 'Send this request as JSON.')
  let value: unknown
  // On Vercel, reading req.body parses the JSON and throws on a malformed body.
  try { value = req.body } catch { throw new ApiError(400, 'The request contains invalid JSON.', 'INVALID_JSON') }
  if (value === undefined) {
    const chunks: Buffer[] = []; let bytes = 0
    for await (const chunk of req) {
      const data = Buffer.from(chunk); bytes += data.length
      if (bytes > MAX_BODY_BYTES) throw new ApiError(413, 'This upload is too large. Choose a smaller photo.')
      chunks.push(data)
    }
    value = Buffer.concat(chunks).toString('utf8')
  }
  if (Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value) ?? '') > MAX_BODY_BYTES) throw new ApiError(413, 'This upload is too large. Choose a smaller photo.')
  if (typeof value === 'string') { try { value = JSON.parse(value) } catch { throw new ApiError(400, 'The request contains invalid JSON.', 'INVALID_JSON') } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError(400, 'The request must contain a JSON object.')
  return value as Record<string, unknown>
}
export function textField(value: unknown, name: string, max = 2000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new ApiError(400, `${name} is required and must be ${max} characters or fewer.`)
  return value.trim()
}
export function json(res: ServerResponse, status: number, value: unknown) {
  res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(value))
}
export function photoPayload(asset: Record<string, unknown>) {
  const value = asset.photoDataUrl
  if (value === undefined || value === '') return { action: 'remove', data: null }
  if (typeof value !== 'string') throw new ApiError(400, 'Choose a valid equipment photo.')
  if (value.startsWith('/api/photos/')) {
    const path = new URL(value, 'https://lms.invalid').pathname
    if (decodeURIComponent(path.slice('/api/photos/'.length)) !== asset.id) throw new ApiError(400, 'The equipment photo does not belong to this asset.')
    return { action: 'keep', data: null }
  }
  if (value.length > 500_000) throw new ApiError(400, 'Equipment photo is too large.')
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
  if (!match || match[2].length % 4 !== 0) throw new ApiError(400, 'Upload a JPEG, PNG or WebP equipment photo.')
  const bytes = Buffer.from(match[2], 'base64')
  const valid = match[1] === 'jpeg' ? bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
    : match[1] === 'png' ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
  if (!valid) throw new ApiError(400, 'Equipment photo does not match its image format.')
  return { action: 'replace', data: value }
}

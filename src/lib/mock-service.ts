import { ASSET_STATUSES, CATEGORIES, CONDITIONS, LABORATORIES, MAX_ASSET_PHOTO_DATA_URL_LENGTH, BORROWER_CODE_MESSAGE, buildReportRows, isValidBorrowerCode, normalizeBorrowerCode, inclusiveDateRange, lifecycleFlags, localDateISO, maxReturnHours, returnHoursLimitMessage, parseLocalDate, publicUsage, type Asset, type Category, type Condition, type LaboratoryRoom, type Role, type TechnicianUsage, type Usage } from './domain'
import { createSeed, type DemoState } from './seed'

const PUBLIC_STORAGE_KEY = 'v313-demo-state-v1'
const PRIVATE_STORAGE_KEY = 'v313-demo-borrowers-v2'
/** Earlier demo builds stored student IDs under this key; it is deleted on load. */
const LEGACY_PRIVATE_STORAGE_KEY = 'v313-demo-borrowers-v1'
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function validatePhoto(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return undefined
  if (typeof value !== 'string' || value.length > MAX_ASSET_PHOTO_DATA_URL_LENGTH) throw new Error('Equipment photo is too large. Choose a smaller image.')
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
  if (!match || match[2].length % 4 !== 0) throw new Error('Equipment photo must be a JPEG, PNG or WebP image upload.')
  let bytes: string
  try { bytes = atob(match[2]) } catch { throw new Error('Equipment photo contains invalid image data.') }
  const startsWith = (signature: number[]) => signature.every((byte, index) => bytes.charCodeAt(index) === byte)
  const valid = match[1] === 'jpeg' ? startsWith([0xff, 0xd8, 0xff])
    : match[1] === 'png' ? startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      : bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP'
  if (!valid) throw new Error('Equipment photo does not match its image format.')
  return value
}

/** A demo API boundary. Production authorization belongs to Node + Supabase RLS. */
export class MockService {
  private state: DemoState
  private committedState: DemoState
  constructor(private persist = false, private clock: () => Date = () => new Date()) {
    this.state = createSeed(clock())
    if (persist && typeof sessionStorage !== 'undefined') {
      try {
        sessionStorage.removeItem(LEGACY_PRIVATE_STORAGE_KEY)
        const stored = sessionStorage.getItem(PUBLIC_STORAGE_KEY)
        const links = sessionStorage.getItem(PRIVATE_STORAGE_KEY)
        if (stored && links) {
          const parsed = JSON.parse(stored) as Pick<DemoState, 'assets' | 'history'>
          const borrowers = JSON.parse(links) as DemoState['borrowers']
          if (Array.isArray(parsed.assets) && Array.isArray(parsed.history) && Array.isArray(borrowers)) {
            const assets = parsed.assets.map((asset) => {
              const migrated = { ...asset, room: LABORATORIES.includes(asset.room) ? asset.room : 'V313' as const }
              try { migrated.photoDataUrl = validatePhoto(asset.photoDataUrl) } catch { delete migrated.photoDataUrl }
              return migrated
            })
            this.state = { assets, history: parsed.history, borrowers }
          }
        }
      } catch { /* Storage can be unavailable. Demo remains functional in memory. */ }
    }
    this.committedState = clone(this.state)
  }

  private store() {
    if (!this.persist || typeof sessionStorage === 'undefined') {
      this.committedState = clone(this.state)
      return
    }
    let previousPublic: string | null = null
    let previousPrivate: string | null = null
    let capturedPrevious = false
    try {
      previousPublic = sessionStorage.getItem(PUBLIC_STORAGE_KEY)
      previousPrivate = sessionStorage.getItem(PRIVATE_STORAGE_KEY)
      capturedPrevious = true
      // Identities are never persisted in the public data object or localStorage.
      sessionStorage.setItem(PUBLIC_STORAGE_KEY, JSON.stringify({ assets: this.state.assets, history: this.state.history }))
      sessionStorage.setItem(PRIVATE_STORAGE_KEY, JSON.stringify(this.state.borrowers))
      this.committedState = clone(this.state)
    } catch {
      this.state = clone(this.committedState)
      if (capturedPrevious) {
        try {
          if (previousPublic === null) sessionStorage.removeItem(PUBLIC_STORAGE_KEY)
          else sessionStorage.setItem(PUBLIC_STORAGE_KEY, previousPublic)
          if (previousPrivate === null) sessionStorage.removeItem(PRIVATE_STORAGE_KEY)
          else sessionStorage.setItem(PRIVATE_STORAGE_KEY, previousPrivate)
        } catch { /* The in-memory transaction remains rolled back if browser storage is unavailable. */ }
      }
      throw new Error('Changes were not saved because browser storage is full or unavailable. Remove a photo or choose a smaller image, then try again.')
    }
  }

  private authorize(role: Role, allowed: Role[]) {
    if (!allowed.includes(role)) throw new Error('This action is not available for your selected role.')
  }
  private asset(id: string) {
    const asset = this.state.assets.find((entry) => entry.id === id)
    if (!asset) throw new Error('The selected asset could not be found.')
    return asset
  }

  async listAssets(role: Role): Promise<Asset[]> {
    this.authorize(role, ['student', 'technician', 'auditor'])
    return clone(this.state.assets)
  }
  async listHistory(role: Role, assetId?: string): Promise<(Usage | TechnicianUsage)[]> {
    this.authorize(role, ['student', 'technician', 'auditor'])
    const entries = this.state.history.filter((entry) => !assetId || entry.assetId === assetId)
    return entries.map((entry) => role === 'technician' ? { ...publicUsage(entry), borrowerId: this.state.borrowers.find((link) => link.usageId === entry.id)?.borrowerId ?? 'Unavailable' } : publicUsage(entry))
  }

  async checkout(role: Role, input: { assetId: string; borrowerId: string; category: Category }): Promise<void> {
    this.authorize(role, ['student', 'technician'])
    const asset = this.asset(input.assetId)
    if (asset.status !== 'Available') throw new Error('Only available assets can be checked out.')
    if (!isValidBorrowerCode(input.borrowerId)) throw new Error(BORROWER_CODE_MESSAGE)
    if (!CATEGORIES.includes(input.category)) throw new Error('Choose a valid usage category.')
    const id = globalThis.crypto?.randomUUID?.() ?? `USE-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    this.state.history.push({ id, assetId: asset.id, category: input.category, checkedOutAt: this.clock().toISOString(), hours: 0, condition: asset.condition, remarks: '' })
    this.state.borrowers.push({ usageId: id, borrowerId: normalizeBorrowerCode(input.borrowerId) })
    asset.status = 'In Use'
    this.store()
  }

  async returnAsset(role: Role, input: { assetId: string; hours: number; condition: Condition; remarks: string }): Promise<void> {
    this.authorize(role, ['student', 'technician'])
    const asset = this.asset(input.assetId)
    if (asset.status !== 'In Use') throw new Error('Only assets currently in use can be returned.')
    if (!Number.isFinite(input.hours) || input.hours <= 0) throw new Error('Utilized hours must be a positive number.')
    if (!CONDITIONS.includes(input.condition)) throw new Error('Choose a valid physical condition.')
    if (!input.remarks.trim()) throw new Error('Condition remarks are required.')
    const usage = this.state.history.find((entry) => entry.assetId === asset.id && !entry.returnedAt)
    if (!usage) throw new Error('The active checkout record could not be found.')
    const limit = maxReturnHours(usage.checkedOutAt, this.clock())
    if (input.hours > limit) throw new Error(returnHoursLimitMessage(limit))
    usage.returnedAt = this.clock().toISOString()
    usage.hours = input.hours
    usage.condition = input.condition
    usage.remarks = input.remarks.trim()
    asset.status = 'Available'
    asset.condition = input.condition
    asset.remarks = input.remarks.trim()
    this.store()
  }

  async saveAsset(role: Role, input: Asset): Promise<void> {
    this.authorize(role, ['technician'])
    const asset = clone(input)
    for (const key of ['id', 'name', 'model', 'manufacturer', 'serial'] as const) {
      asset[key] = asset[key].trim()
      if (!asset[key]) throw new Error(`${key === 'id' ? 'Asset ID' : key} is required.`)
    }
    if (!LABORATORIES.includes(asset.room)) throw new Error('Choose a valid laboratory room: V313 or V302A.')
    const photo = validatePhoto(asset.photoDataUrl)
    if (photo) asset.photoDataUrl = photo
    else delete asset.photoDataUrl
    if (!ASSET_STATUSES.includes(asset.status) || !CONDITIONS.includes(asset.condition)) throw new Error('Choose a valid status and condition.')
    const today = localDateISO(this.clock())
    parseLocalDate(asset.purchasedOn)
    parseLocalDate(asset.lastCalibratedOn)
    if (asset.purchasedOn > today || asset.lastCalibratedOn > today) throw new Error('Purchase and calibration dates cannot be in the future.')
    const existing = this.state.assets.find((entry) => entry.id === asset.id)
    if (!existing) {
      const normalizedId = asset.id.toLowerCase()
      if (this.state.assets.some((entry) => entry.id.toLowerCase() === normalizedId)) throw new Error('That Asset ID already belongs to another asset.')
      if (this.state.history.some((entry) => entry.assetId.toLowerCase() === normalizedId)) throw new Error('That Asset ID is reserved by permanent usage history. Choose a new Asset ID.')
    }
    if (this.state.assets.some((entry) => entry.id !== asset.id && entry.serial.toLowerCase() === asset.serial.toLowerCase())) throw new Error('That serial number already belongs to another asset.')
    if (!existing && asset.status !== 'Available') throw new Error('New assets must start as Available. Use the checkout or calibration action to change status.')
    if (existing && asset.status !== existing.status) throw new Error('Use the checkout, return, or calibration action to change asset status.')
    if (asset.status === 'In Transit / Out for Calibration') {
      if (!asset.transitStart || !asset.estimatedReturn) throw new Error('Transit start and estimated return dates are required.')
      inclusiveDateRange(asset.transitStart, asset.estimatedReturn)
    }
    if (existing) {
      Object.assign(existing, asset)
      if (!photo) delete existing.photoDataUrl
    }
    else this.state.assets.push(asset)
    this.store()
  }

  async deleteAsset(role: Role, id: string): Promise<void> {
    this.authorize(role, ['technician'])
    const asset = this.asset(id)
    if (asset.status !== 'Available') throw new Error('Return the asset or complete its calibration before deleting it.')
    // Transaction records stay intact. The demo removes only the inventory entry.
    this.state.assets = this.state.assets.filter((entry) => entry.id !== id)
    this.store()
  }

  async sendForCalibration(role: Role, input: { assetId: string; transitStart: string; estimatedReturn: string }): Promise<void> {
    this.authorize(role, ['technician'])
    const asset = this.asset(input.assetId)
    if (asset.status !== 'Available') throw new Error('Only available assets can be sent for calibration.')
    const flags = lifecycleFlags(asset, this.clock())
    if (!flags.calibrationDue && !flags.replacementRecommended && asset.condition !== 'Needs Repair') throw new Error('This asset has no lifecycle or repair flag.')
    inclusiveDateRange(input.transitStart, input.estimatedReturn)
    if (input.transitStart > localDateISO(this.clock())) throw new Error('Transit start cannot be in the future.')
    asset.status = 'In Transit / Out for Calibration'
    asset.transitStart = input.transitStart
    asset.estimatedReturn = input.estimatedReturn
    asset.remarks = `Out for calibration since ${input.transitStart}. Estimated return: ${input.estimatedReturn}.`
    this.store()
  }

  async completeCalibration(role: Role, assetId: string, calibrationDate: string): Promise<void> {
    this.authorize(role, ['technician'])
    const asset = this.asset(assetId)
    if (asset.status !== 'In Transit / Out for Calibration') throw new Error('This asset is not out for calibration.')
    parseLocalDate(calibrationDate)
    if (calibrationDate > localDateISO(this.clock()) || (asset.transitStart && calibrationDate < asset.transitStart)) throw new Error('Calibration date must be between transit start and today.')
    asset.status = 'Available'
    asset.lastCalibratedOn = calibrationDate
    asset.remarks = `Calibration completed ${calibrationDate}. Returned to ${asset.room}.`
    delete asset.transitStart
    delete asset.estimatedReturn
    this.store()
  }

  async reports(role: Role, from: string, to: string, room?: LaboratoryRoom) {
    this.authorize(role, ['technician', 'auditor'])
    if (room !== undefined && !LABORATORIES.includes(room)) throw new Error('Choose a valid laboratory room.')
    return buildReportRows(this.state.assets.filter((asset) => !room || asset.room === room), this.state.history, from, to)
  }
  async reset(): Promise<void> {
    this.state = createSeed(this.clock())
    this.store()
  }
}

export const mockService = new MockService(true)

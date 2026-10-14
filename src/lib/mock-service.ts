import { ASSET_STATUSES, CATEGORIES, CONDITIONS, buildReportRows, inclusiveDateRange, lifecycleFlags, localDateISO, parseLocalDate, publicUsage, type Asset, type Category, type Condition, type Role, type TechnicianUsage, type Usage } from './domain'
import { createSeed, type DemoState } from './seed'

const PUBLIC_STORAGE_KEY = 'v313-demo-state-v1'
const PRIVATE_STORAGE_KEY = 'v313-demo-borrowers-v1'
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

/** A demo API boundary. Production authorization belongs to Node + Supabase RLS. */
export class MockService {
  private state: DemoState
  constructor(private persist = false, private clock: () => Date = () => new Date()) {
    this.state = createSeed(clock())
    if (persist && typeof sessionStorage !== 'undefined') {
      try {
        const stored = sessionStorage.getItem(PUBLIC_STORAGE_KEY)
        const links = sessionStorage.getItem(PRIVATE_STORAGE_KEY)
        if (stored && links) {
          const parsed = JSON.parse(stored) as Pick<DemoState, 'assets' | 'history'>
          const borrowers = JSON.parse(links) as DemoState['borrowers']
          if (Array.isArray(parsed.assets) && Array.isArray(parsed.history) && Array.isArray(borrowers)) this.state = { ...parsed, borrowers }
        }
      } catch { /* Storage can be unavailable. Demo remains functional in memory. */ }
    }
  }

  private store() {
    if (!this.persist || typeof sessionStorage === 'undefined') return
    try {
      // Identities are never persisted in the public data object or localStorage.
      sessionStorage.setItem(PUBLIC_STORAGE_KEY, JSON.stringify({ assets: this.state.assets, history: this.state.history }))
      sessionStorage.setItem(PRIVATE_STORAGE_KEY, JSON.stringify(this.state.borrowers))
    } catch { /* Browser storage quota does not block demo transactions. */ }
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
    if (!input.borrowerId.trim()) throw new Error('Borrower ID is required.')
    if (input.borrowerId.trim().length > 100) throw new Error('Borrower ID must be 100 characters or fewer.')
    if (!CATEGORIES.includes(input.category)) throw new Error('Choose a valid usage category.')
    const id = globalThis.crypto?.randomUUID?.() ?? `USE-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    this.state.history.push({ id, assetId: asset.id, category: input.category, checkedOutAt: this.clock().toISOString(), hours: 0, condition: asset.condition, remarks: '' })
    this.state.borrowers.push({ usageId: id, borrowerId: input.borrowerId.trim() })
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
    if (existing) Object.assign(existing, asset)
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
    asset.remarks = `Calibration completed ${calibrationDate}. Returned to V313.`
    delete asset.transitStart
    delete asset.estimatedReturn
    this.store()
  }

  async reports(role: Role, from: string, to: string) {
    this.authorize(role, ['technician', 'auditor'])
    return buildReportRows(this.state.assets, this.state.history, from, to)
  }
  async reset(): Promise<void> {
    this.state = createSeed(this.clock())
    this.store()
  }
}

export const mockService = new MockService(true)

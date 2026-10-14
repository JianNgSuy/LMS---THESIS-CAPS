import { calendarDaysUntil, lifecycleFlags, parseLocalDate, type Asset } from './domain'

export interface UrgentAsset {
  asset: Asset
  reasons: string[]
  priority: 0 | 1 | 2
  overdueDays: number
}

/** Urgency uses maintenance facts only; it never needs borrower records. */
export function getUrgentAssets(assets: Asset[], today: string): UrgentAsset[] {
  const now = parseLocalDate(today)
  const selected = new Map<string, UrgentAsset>()

  for (const asset of assets) {
    if (selected.has(asset.id)) continue
    const inTransit = asset.status === 'In Transit / Out for Calibration'
    const daysUntilReturn = inTransit && asset.estimatedReturn
      ? calendarDaysUntil(asset.estimatedReturn, now)
      : 0
    const overdueDays = Math.max(0, -daysUntilReturn)
    const needsRepair = asset.condition === 'Needs Repair'
    const calibrationDue = !inTransit && lifecycleFlags(asset, now).calibrationDue
    const reasons: string[] = []

    if (overdueDays > 0) reasons.push(`Calibration return ${overdueDays} day${overdueDays === 1 ? '' : 's'} overdue`)
    if (needsRepair) reasons.push('Needs repair')
    if (calibrationDue) reasons.push('Calibration Due')
    if (reasons.length === 0) continue

    selected.set(asset.id, {
      asset,
      reasons,
      priority: overdueDays > 0 ? 0 : needsRepair ? 1 : 2,
      overdueDays,
    })
  }

  return [...selected.values()].sort((left, right) =>
    left.priority - right.priority || right.overdueDays - left.overdueDays || left.asset.id.localeCompare(right.asset.id),
  )
}

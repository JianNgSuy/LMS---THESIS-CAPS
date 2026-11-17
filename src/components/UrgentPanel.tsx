import { useId, useMemo, useState } from 'react'
import { AlertCircle, ArrowUpRight, CheckCircle2, ChevronDown, ChevronUp, ClipboardCheck, Wrench } from 'lucide-react'
import { type Asset, type LaboratoryRoom } from '@/lib/domain'
import { getUrgentAssets, urgencyClass, type UrgentAction } from '@/lib/urgent'
import './urgent-panel.css'

interface UrgentPanelProps {
  assets: Asset[]
  room: LaboratoryRoom
  today: string
  onSelect: (asset: Asset) => void
  /** Opens the workflow that resolves the item. Omitted for roles that cannot manage maintenance. */
  onAction?: (asset: Asset, action: UrgentAction) => void
  compact?: boolean
}

export function UrgentPanel({ assets, room, today, onSelect, onAction, compact = false }: UrgentPanelProps) {
  const [expanded, setExpanded] = useState(() =>
    !compact && (typeof window === 'undefined' || !window.matchMedia('(max-width: 600px)').matches),
  )
  const bodyId = useId()
  const urgent = useMemo(() => getUrgentAssets(assets.filter(asset => asset.room === room), today), [assets, room, today])
  const ToggleIcon = expanded ? ChevronDown : ChevronUp

  return (
    <aside className={`urgent-panel ${urgent.length > 0 ? 'has-urgent' : ''}`} aria-label={`Urgent equipment in ${room} Laboratory Equipment Room`}>
      <button
        type="button"
        className="urgent-panel-toggle"
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={() => setExpanded(value => !value)}
      >
        <span className={`urgent-panel-icon ${urgent.length === 0 ? 'is-clear' : ''}`}>
          {urgent.length > 0 ? <AlertCircle size={17} aria-hidden="true" /> : <CheckCircle2 size={17} aria-hidden="true" />}
        </span>
        <span className="urgent-panel-heading"><strong>Urgent attention</strong><span>{room}</span></span>
        <span className="urgent-panel-count" aria-live="polite" aria-atomic="true">{urgent.length}<span className="sr-only"> urgent assets</span></span>
        <ToggleIcon size={16} className="urgent-panel-chevron" aria-hidden="true" />
      </button>
      <div id={bodyId} className="urgent-panel-body" hidden={!expanded}>
        {urgent.length === 0 ? (
          <p className="urgent-panel-empty">No urgent equipment in this laboratory.</p>
        ) : (
          <ul className="urgent-panel-list">
            {urgent.map(({ asset, reasons, priority, action }) => (
              <li key={asset.id} className={`urgent-panel-entry ${urgencyClass[priority]}`}>
                <button type="button" className="urgent-panel-item" onClick={() => onSelect(asset)} aria-label={`View ${asset.id}: ${reasons.join('; ')}`}>
                  <span className="urgent-panel-item-top"><span>{asset.id}</span><ArrowUpRight size={14} aria-hidden="true" /></span>
                  <strong className="urgent-panel-asset-name">{asset.name}</strong>
                  <span className="urgent-panel-reasons">
                    {reasons.map(reason => <span key={reason}>{reason}</span>)}
                  </span>
                </button>
                {onAction && action && <button type="button" className="urgent-panel-action" onClick={() => onAction(asset, action)}>
                  {action === 'calibration' ? <Wrench size={13} aria-hidden="true" /> : <ClipboardCheck size={13} aria-hidden="true" />}
                  {action === 'calibration' ? 'Send for calibration' : 'Complete calibration'}
                  <span className="sr-only"> for {asset.id}</span>
                </button>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  )
}

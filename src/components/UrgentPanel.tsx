import { useId, useMemo, useState } from 'react'
import { AlertCircle, ArrowUpRight, CheckCircle2, ChevronDown, ChevronUp } from 'lucide-react'
import { type Asset, type LaboratoryRoom } from '@/lib/domain'
import { getUrgentAssets } from '@/lib/urgent'
import './urgent-panel.css'

interface UrgentPanelProps {
  assets: Asset[]
  room: LaboratoryRoom
  today: string
  onSelect: (asset: Asset) => void
  compact?: boolean
}

export function UrgentPanel({ assets, room, today, onSelect, compact = false }: UrgentPanelProps) {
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
        <span className="urgent-panel-heading"><strong>Urgent attention</strong><span>{room} · Laboratory Equipment Room</span></span>
        <span className="urgent-panel-count" aria-live="polite" aria-atomic="true">{urgent.length}<span className="sr-only"> urgent assets</span></span>
        <ToggleIcon size={16} className="urgent-panel-chevron" aria-hidden="true" />
      </button>
      <div id={bodyId} className="urgent-panel-body" hidden={!expanded}>
        {urgent.length === 0 ? (
          <p className="urgent-panel-empty">No urgent equipment in this laboratory.</p>
        ) : (
          <ul className="urgent-panel-list">
            {urgent.map(({ asset, reasons, priority }) => (
              <li key={asset.id}>
                <button type="button" className="urgent-panel-item" onClick={() => onSelect(asset)} aria-label={`View ${asset.id}: ${reasons.join('; ')}`}>
                  <span className="urgent-panel-item-top"><span>{asset.id}</span><ArrowUpRight size={14} aria-hidden="true" /></span>
                  <strong className="urgent-panel-asset-name">{asset.name}</strong>
                  <span className={`urgent-panel-reasons ${priority === 0 ? 'is-overdue' : ''}`}>
                    {reasons.map(reason => <span key={reason}>{reason}</span>)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  )
}

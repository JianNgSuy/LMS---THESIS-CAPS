import { useEffect, useState } from 'react'
import { AlertTriangle, ClipboardCheck, Clock3, ReceiptText } from 'lucide-react'
import { awaitingInspection, hasOutstandingLiability, isOverdue, type Asset, type Role, type TechnicianUsage, type Usage } from '../lib/domain'
import type { Workflow } from './WorkflowDialogs'
import { Button } from './ui/button'
import './overdue-page.css'

type Entry = Usage | TechnicianUsage
type Props = { role: Role; assets: Asset[]; history: Entry[]; onOpenWorkflow: (workflow: Workflow) => void }

const time = (value: string) => new Intl.DateTimeFormat('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value))

/** "1 h 20 min" style lateness, rounded down to whole minutes. */
export function lateness(dueAt: string, now = new Date()): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - new Date(dueAt).getTime()) / 60_000))
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60), rest = minutes % 60
  return [days && `${days} d`, hours && `${hours} h`, (rest || (!days && !hours)) && `${rest} min`].filter(Boolean).join(' ')
}

/**
 * Overdue & notices (technician feedback F-4, F-6). Students see which equipment is late or has a
 * replacement / reimbursement notice, without any borrower code; technicians also see the borrower code
 * and can inspect returns.
 */
export function OverduePage({ role, assets, history, onOpenWorkflow }: Props) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(id) }, [])
  const byId = new Map(assets.map(asset => [asset.id, asset]))
  const inRoom = history.filter(entry => byId.has(entry.assetId))
  const overdue = inRoom.filter(entry => isOverdue(entry, now)).sort((a, b) => a.dueAt!.localeCompare(b.dueAt!))
  const toInspect = role === 'technician' ? inRoom.filter(awaitingInspection).sort((a, b) => a.returnedAt!.localeCompare(b.returnedAt!)) : []
  const notices = inRoom.filter(hasOutstandingLiability).sort((a, b) => (b.returnedAt ?? '').localeCompare(a.returnedAt ?? ''))
  const technician = role === 'technician'
  const label = (asset: Asset) => <><strong>{asset.name}</strong><span>{asset.id}{asset.amoNumber ? ` · AMO ${asset.amoNumber}` : ''}</span></>
  const borrower = (entry: Entry) => technician && 'borrowerId' in entry ? <span className="overdue-borrower">Borrower code <strong>{entry.borrowerId}</strong></span> : null

  return <div className="overdue-page">
    <section aria-labelledby="overdue-heading">
      <div className="section-heading"><div><h2 id="overdue-heading"><Clock3 size={16} aria-hidden="true" /> Overdue equipment</h2><p>Equipment is due back 15 minutes before the class ends (student handbook).</p></div><span className="overdue-count">{overdue.length}</span></div>
      {overdue.length === 0 ? <p className="overdue-empty">No overdue equipment. Everything borrowed is still within its due time.</p> : <ul className="overdue-list">{overdue.map(entry => { const asset = byId.get(entry.assetId)!; return <li key={entry.id} className="is-late">
        <div className="overdue-main">{label(asset)}</div>
        <div className="overdue-meta"><span className="overdue-late"><AlertTriangle size={13} aria-hidden="true" /> {lateness(entry.dueAt!, now)} overdue</span><span>Due {time(entry.dueAt!)} · out since {time(entry.checkedOutAt)}</span>{borrower(entry)}</div>
        {!technician && <p className="overdue-note">If you borrowed this, return it to the laboratory technician now.</p>}
        {asset.status === 'In Use' && role !== 'auditor' && <Button variant="outline" className="h-8 text-xs" onClick={() => onOpenWorkflow({ type: 'return', asset })}>Return equipment</Button>}
      </li> })}</ul>}
    </section>

    {technician && <section aria-labelledby="inspect-heading">
      <div className="section-heading"><div><h2 id="inspect-heading"><ClipboardCheck size={16} aria-hidden="true" /> Returns to inspect</h2><p>Check each returned unit and record its condition. Students do not grade the condition themselves.</p></div><span className="overdue-count">{toInspect.length}</span></div>
      {toInspect.length === 0 ? <p className="overdue-empty">All returns have been inspected.</p> : <ul className="overdue-list">{toInspect.map(entry => { const asset = byId.get(entry.assetId)!; return <li key={entry.id}>
        <div className="overdue-main">{label(asset)}</div>
        <div className="overdue-meta"><span>Returned {time(entry.returnedAt!)} · {entry.hours} h · {entry.category}</span>{borrower(entry)}{entry.remarks && <span>Remarks: {entry.remarks}</span>}</div>
        <Button className="h-8 text-xs" onClick={() => onOpenWorkflow({ type: 'inspect', asset, usage: entry })}>Inspect</Button>
      </li> })}</ul>}
    </section>}

    <section aria-labelledby="notices-heading">
      <div className="section-heading"><div><h2 id="notices-heading"><ReceiptText size={16} aria-hidden="true" /> Replacement and reimbursement notices</h2><p>Borrowed equipment must be returned in good condition, or replaced or paid for when damaged or lost.</p></div><span className="overdue-count">{notices.length}</span></div>
      {notices.length === 0 ? <p className="overdue-empty">No outstanding replacement or reimbursement notices.</p> : <ul className="overdue-list">{notices.map(entry => { const asset = byId.get(entry.assetId)!; return <li key={entry.id} className="is-notice">
        <div className="overdue-main">{label(asset)}</div>
        <div className="overdue-meta"><span className="overdue-late">{entry.liability}</span><span>Borrowed {time(entry.checkedOutAt)}{entry.returnedAt ? ` · returned ${time(entry.returnedAt)}` : ''}</span>{borrower(entry)}</div>
        {entry.liabilityNotes && <p className="overdue-note">{entry.liabilityNotes}</p>}
        {!technician && <p className="overdue-note">If you borrowed this, see the laboratory technician to settle it.</p>}
        {technician && <Button variant="outline" className="h-8 text-xs" onClick={() => onOpenWorkflow({ type: 'inspect', asset, usage: entry })}>Update status</Button>}
      </li> })}</ul>}
    </section>
  </div>
}

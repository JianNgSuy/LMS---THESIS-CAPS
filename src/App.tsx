import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Activity, AlertTriangle, ArrowLeftRight, ArrowRight, ArrowUpRight, Boxes, CalendarDays, CheckCircle2, ChevronRight, CircleAlert, ClipboardCheck, Clock3, Download, Eye, FileText, FlaskConical, GraduationCap, Grid2X2, LayoutDashboard, List, ListTree, LoaderCircle, LockKeyhole, LogOut, MapPin, PanelLeft, Radio, Plus, RotateCcw, Search, ShieldCheck, Stethoscope, Trash2, Wrench, X, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AssetPhoto } from '@/components/AssetPhoto'
import { UrgentPanel } from '@/components/UrgentPanel'
import { OverduePage } from '@/components/OverduePage'
import { AssetStatusBadge } from '@/components/AssetStatusBadge'
import { WorkflowDialogs, type Workflow } from '@/components/WorkflowDialogs'
import { TechnicianLogin } from '@/components/TechnicianLogin'
import { RoomMap, type LocationRequest, type MapSelection } from '@/components/RoomMap'
import { LocationTree, type RoomLocations, type TreeSelection } from '@/components/LocationTree'
import { DiagnosticsPage, StatusLight, useHealth } from '@/components/Diagnostics'
import { closeLabSession, describeError, getLabSession, hasTechnicianAccess, isLabSessionClosePending, leaveTechnicianMode, onAccessError, service, signInTechnician } from '@/lib/service'
import { getUrgentAssets } from '@/lib/urgent'
import { LABORATORIES, REPORT_COLUMNS, awaitingInspection, calendarDaysUntil, hasOutstandingLiability, isOverdue, calibrationDueDate, lifecycleFlags, localDateISO, parseLocalDate, type Asset, type LaboratoryRoom, type Role, type Usage, type TechnicianUsage, type ReportRow } from '@/lib/domain'

type Page = 'map' | 'dashboard' | 'equipment' | 'borrowing' | 'overdue' | 'maintenance' | 'reports' | 'diagnostics'
type Filter = 'All equipment' | 'Available' | 'In Use' | 'In Transit / Out for Calibration' | 'Calibration Due'
const roleLabels: Record<Role, string> = { student: 'Student', technician: 'Technician', auditor: 'Auditor' }
const roleDescriptions: Record<Role, string> = { student: 'Student / Researcher', technician: 'Laboratory Technician / Admin', auditor: 'Accreditation Auditor' }
const roleIcons: Record<Role, LucideIcon> = { student: GraduationCap, technician: ShieldCheck, auditor: ClipboardCheck }
const pages: { id: Page; name: string; icon: LucideIcon }[] = [
  { id: 'dashboard', name: 'Overview', icon: LayoutDashboard }, { id: 'map', name: 'Room tracking', icon: MapPin }, { id: 'equipment', name: 'Equipment inventory', icon: Boxes }, { id: 'borrowing', name: 'Borrowing & returns', icon: ArrowLeftRight }, { id: 'overdue', name: 'Overdue & notices', icon: Clock3 }, { id: 'maintenance', name: 'Lifecycle & maintenance', icon: Wrench }, { id: 'reports', name: 'Utilization reports', icon: FileText }, { id: 'diagnostics', name: 'Diagnostics', icon: Stethoscope },
]
const dateText = (date: string) => parseLocalDate(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const timestampText = (date: string) => new Date(date).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
function AlertBadges({ asset }: { asset: Asset }) {
  const flags = lifecycleFlags(asset)
  const due = asset.status === 'In Use' && asset.dueAt ? new Date(asset.dueAt) : null
  return <div className="asset-alert">{due && <span className={`alert-chip ${due < new Date() ? 'danger-chip' : ''}`}><Clock3 size={10} /> {due < new Date() ? 'Overdue' : `Due ${due.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`}</span>}{flags.calibrationDue && <span className="alert-chip"><Wrench size={10} /> Calibration Due</span>}{flags.replacementRecommended && <span className="alert-chip danger-chip"><RotateCcw size={10} /> Replacement Recommended</span>}</div>
}
function ReturnCountdown({ asset }: { asset: Asset }) {
  if (!asset.estimatedReturn) return null
  const days = calendarDaysUntil(asset.estimatedReturn)
  return <span className={`countdown ${days < 0 ? 'overdue' : ''}`}><Clock3 size={12} />{days < 0 ? `${Math.abs(days)} day${days === -1 ? '' : 's'} overdue` : days === 0 ? 'Expected today' : `Expected in ${days} day${days === 1 ? '' : 's'}`}</span>
}
function Stat({ title, value, tone }: { title: string; value: number; tone?: 'good' | 'warn' }) {
  return <div className={`stat-card ${tone ?? ''}`}><div className="stat-title">{title}</div><div className="stat-value">{value}</div></div>
}

export default function App() {
  const [role, setRole] = useState<Role>('student')
  const roleRef = useRef(role); roleRef.current = role
  const accessGeneration = useRef(0)
  const loginAttempt = useRef(0)
  const [sessionStatus, setSessionStatus] = useState<'checking' | 'locked' | 'unlocked'>('checking')
  const [sessionMessage, setSessionMessage] = useState('')
  const [sessionExpiresAt, setSessionExpiresAt] = useState<string>()
  const [pendingRole, setPendingRole] = useState<'technician' | 'auditor' | null>(null)
  const [closingSession, setClosingSession] = useState(false)
  const [closePending, setClosePending] = useState(isLabSessionClosePending)
  const [page, setPage] = useState<Page>('dashboard')
  const [allAssets, setAssets] = useState<Asset[]>([])
  const [selectedRoom, setSelectedRoom] = useState<LaboratoryRoom>('V313')
  const [history, setHistory] = useState<(Usage | TechnicianUsage)[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('All equipment')
  const [layout, setLayout] = useState<'grid' | 'list'>('grid')
  const [workflow, setWorkflow] = useState<Workflow>(null)
  // Text labels are shown by default on desktop; the rail can still be collapsed to icons.
  const [navExpanded, setNavExpanded] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 1200px)').matches)
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null)
  const [revision, setRevision] = useState(0)
  const [today, setToday] = useState(localDateISO())
  const [reportRows, setReportRows] = useState<ReportRow[]>([])
  const [reportError, setReportError] = useState('')
  const [reportLoading, setReportLoading] = useState(false)
  const [exportingReport, setExportingReport] = useState<'csv' | 'pdf' | null>(null)
  const [term, setTerm] = useState('custom')
  const [from, setFrom] = useState(() => { const d = new Date(); d.setDate(d.getDate() - 90); return localDateISO(d) })
  const [to, setTo] = useState(localDateISO())
  const [locations, setLocations] = useState<Partial<Record<LaboratoryRoom, RoomLocations>>>({})
  const [locationRequest, setLocationRequest] = useState<LocationRequest | null>(null)
  const [mapSelection, setMapSelection] = useState<MapSelection>({ shelfId: null, assetId: null })
  const requestSeq = useRef(0)
  const rangeInvalid = Boolean(from && to && to < from)
  const assets = allAssets.filter(asset => asset.room === selectedRoom)
  const canEdit = role === 'technician'
  const canReport = role !== 'student'
  const nav = pages.filter(item => role === 'student' ? !['maintenance', 'reports', 'diagnostics'].includes(item.id) : role === 'auditor' ? !['equipment', 'borrowing', 'overdue', 'diagnostics'].includes(item.id) : true)
  const health = useHealth()

  const activateRole = useCallback((next: Role) => {
    accessGeneration.current += 1
    roleRef.current = next
    setHistory([]); setReportRows([]); setWorkflow(null); setToast(null); setRole(next)
    setPage('dashboard'); setQuery(''); setFilter('All equipment')
    setReportError(''); setExportingReport(null)
    if (next === 'student') void leaveTechnicianMode()
  }, [])
  const lockWorkspace = useCallback((message = 'The laboratory browser is locked. A technician can sign in to reopen it.') => {
    loginAttempt.current += 1
    activateRole('student')
    setAssets([]); setLoading(false); setLoadError(''); setPendingRole(null)
    setSessionExpiresAt(undefined); setSessionMessage(message); setSessionStatus('locked')
  }, [activateRole])

  const refresh = useCallback(async () => {
    const selected = roleRef.current
    const generation = accessGeneration.current
    const [nextAssets, nextHistory] = await Promise.all([service.listAssets(selected), service.listHistory(selected)])
    if (roleRef.current === selected && accessGeneration.current === generation) { setAssets(nextAssets); setHistory(nextHistory); setRevision(n => n + 1); setLoadError('') }
  }, [])
  useEffect(() => {
    let active = true
    if (isLabSessionClosePending()) {
      setClosePending(true); setSessionStatus('locked')
      setSessionMessage('Unable to close the server session. Retry closing it before leaving this browser.')
      return
    }
    getLabSession().then(session => {
      if (!active) return
      setSessionStatus(session.unlocked ? 'unlocked' : 'locked')
      setSessionExpiresAt(session.expiresAt)
    }).catch(cause => { if (active) { setSessionStatus('locked'); setSessionMessage(cause instanceof Error ? cause.message : 'Unable to connect to the laboratory service.') } })
    return () => { active = false }
  }, [])
  useEffect(() => onAccessError(code => {
    if (code === 'TERMINAL_LOCKED') lockWorkspace('This laboratory session has ended. A technician must sign in to unlock it again.')
    else {
      const next = roleRef.current === 'auditor' ? 'auditor' : 'technician'
      activateRole('student'); setPendingRole(next)
    }
  }), [activateRole, lockWorkspace])
  useEffect(() => {
    if (sessionStatus !== 'unlocked' || !sessionExpiresAt) return
    const remaining = new Date(sessionExpiresAt).getTime() - Date.now()
    if (!Number.isFinite(remaining)) return
    if (remaining <= 0) { lockWorkspace('This laboratory session has expired. A technician must sign in again.'); return }
    const id = setTimeout(() => lockWorkspace('This laboratory session has expired. A technician must sign in again.'), Math.min(remaining, 2147483647))
    return () => clearTimeout(id)
  }, [sessionStatus, sessionExpiresAt, lockWorkspace])
  useEffect(() => {
    if (sessionStatus !== 'unlocked') return
    const checkSession = () => {
      const generation = accessGeneration.current
      void getLabSession().then(session => { if (generation === accessGeneration.current && !session.unlocked) lockWorkspace('This laboratory session has ended. A technician must sign in again.') }).catch(() => undefined)
    }
    window.addEventListener('focus', checkSession)
    return () => window.removeEventListener('focus', checkSession)
  }, [sessionStatus, lockWorkspace])
  useEffect(() => {
    if (sessionStatus !== 'unlocked') return
    let active = true
    const generation = accessGeneration.current
    setLoading(true)
    refresh().catch(e => { if (active && generation === accessGeneration.current) setLoadError(describeError(e, 'Unable to load laboratory records.')) }).finally(() => { if (active && generation === accessGeneration.current) setLoading(false) })
    return () => { active = false }
  }, [role, refresh, sessionStatus])
  useEffect(() => {
    if (sessionStatus !== 'unlocked') { setLocations({}); return }
    let active = true
    const generation = accessGeneration.current
    for (const room of LABORATORIES) service.tracking(room)
      .then(next => { if (active && generation === accessGeneration.current) storeLocations(room, next) })
      .catch(() => { if (active && generation === accessGeneration.current) setLocations(prev => prev[room] && !prev[room]?.unavailable ? prev : { ...prev, [room]: { layout: null, tags: [], unavailable: true } }) })
    return () => { active = false }
  }, [sessionStatus, role, revision])
  useEffect(() => { if (!toast) return; const id = setTimeout(() => setToast(null), 4500); return () => clearTimeout(id) }, [toast])
  useEffect(() => { const id = setInterval(() => setToday(localDateISO()), 60000); return () => clearInterval(id) }, [])
  useEffect(() => {
    let active = true
    const generation = accessGeneration.current
    if (sessionStatus !== 'unlocked' || !canReport || page !== 'reports') { setReportRows([]); return }
    // An end date before the start date is shown as a field error; no report is requested until it is fixed.
    if (rangeInvalid) { setReportRows([]); setReportError(''); setReportLoading(false); return }
    setReportLoading(true); setReportError(''); setReportRows([])
    service.reports(role, from, to, selectedRoom).then(rows => { if (active && generation === accessGeneration.current) setReportRows(rows) }).catch(e => { if (active && generation === accessGeneration.current) setReportError(describeError(e, 'Unable to generate report.')) }).finally(() => { if (active && generation === accessGeneration.current) setReportLoading(false) })
    return () => { active = false }
  }, [role, page, canReport, from, to, rangeInvalid, revision, selectedRoom, sessionStatus])

  function switchRole(next: Role) {
    if (next === roleRef.current) return
    if (next !== 'student' && !hasTechnicianAccess()) { setPendingRole(next); return }
    activateRole(next)
  }
  async function authenticate(username: string, password: string) {
    const attempt = ++loginAttempt.current
    const next = pendingRole ?? 'technician'
    const session = await signInTechnician(username, password)
    if (attempt !== loginAttempt.current) { await leaveTechnicianMode(); throw new Error('Sign-in was cancelled. Please try again.') }
    setSessionExpiresAt(session.expiresAt); setSessionMessage(''); setClosePending(false); setSessionStatus('unlocked')
    activateRole(next); setPendingRole(null)
  }
  async function closeSession() {
    if (closingSession) return
    setClosingSession(true); setClosePending(true)
    lockWorkspace('Closing the laboratory session…')
    try { await closeLabSession(); setClosePending(false); setSessionMessage('The laboratory session is closed. A technician can sign in to reopen it.') }
    catch { setSessionMessage('Unable to close the server session. Retry closing it before leaving this browser.') }
    finally { setClosingSession(false) }
  }
  /** Keeps the explorer in step with the map's snapshots without re-rendering on identical polls. */
  const storeLocations = useCallback((room: LaboratoryRoom, next: RoomLocations) => {
    setLocations(prev => {
      const current = prev[room]
      if (current && !current.unavailable && JSON.stringify(current.layout) === JSON.stringify(next.layout) && JSON.stringify(current.tags) === JSON.stringify(next.tags)) return prev
      return { ...prev, [room]: { layout: next.layout, tags: next.tags } }
    })
  }, [])
  const overlayNav = () => window.matchMedia('(max-width: 1199px)').matches
  function requestLocation(room: LaboratoryRoom, kind: LocationRequest['kind'], id: string) {
    if (room !== selectedRoom) selectRoom(room)
    if (page !== 'map') navigate('map'); else if (overlayNav()) setNavExpanded(false)
    setLocationRequest({ seq: ++requestSeq.current, room, kind, id })
  }
  function selectTreeAsset(room: LaboratoryRoom, asset: Asset) {
    const placed = locations[room]?.tags.some(t => t.assetId === asset.id)
    if (placed) { requestLocation(room, 'asset', asset.id); return }
    // Equipment without a tag has no map position: use the existing details view.
    if (room !== selectedRoom) selectRoom(room)
    if (overlayNav()) setNavExpanded(false)
    setWorkflow({ type: 'details', asset })
  }
  const detailsAsset = workflow?.type === 'details' ? workflow.asset : undefined
  const treeSelection: TreeSelection = page === 'map' && mapSelection.assetId ? { kind: 'asset', room: selectedRoom, assetId: mapSelection.assetId }
    : page === 'map' && mapSelection.shelfId ? { kind: 'shelf', room: selectedRoom, shelfId: mapSelection.shelfId }
    : detailsAsset ? { kind: 'asset', room: detailsAsset.room, assetId: detailsAsset.id }
    : { kind: 'room', room: selectedRoom }
  function selectRoom(room: LaboratoryRoom) {
    setSelectedRoom(room); setWorkflow(null); setQuery(''); setFilter('All equipment'); setReportRows([]); setToast(null)
  }
  function navigate(next: Page) { setPage(next); setQuery(''); setFilter('All equipment'); if (overlayNav()) setNavExpanded(false) }
  async function success(message: string) { await refresh(); setWorkflow(null); setToast({ text: message }) }
  async function retryRecords() {
    const generation = accessGeneration.current
    setLoading(true)
    try { await refresh() }
    catch (cause) { if (generation === accessGeneration.current) setLoadError(describeError(cause, 'Unable to load laboratory records.')) }
    finally { if (generation === accessGeneration.current) setLoading(false) }
  }
  function openAssetAction(asset: Asset) {
    if (role === 'auditor') setWorkflow({ type: 'details', asset })
    else if (asset.status === 'In Use') setWorkflow({ type: 'return', asset })
    else if (asset.status === 'Available') setWorkflow({ type: 'checkout', asset })
    else setWorkflow({ type: 'details', asset })
  }
  function actionLabel(asset: Asset) { return role === 'auditor' ? 'View compliance' : asset.status === 'Available' ? 'Quick checkout' : asset.status === 'In Use' ? 'Return asset' : 'View calibration details' }
  const available = assets.filter(a => a.status === 'Available')
  const inUse = assets.filter(a => a.status === 'In Use')
  const inTransit = assets.filter(a => a.status === 'In Transit / Out for Calibration')
  const flagged = assets.filter(a => { const f = lifecycleFlags(a, parseLocalDate(today)); return f.calibrationDue || f.replacementRecommended || a.condition === 'Needs Repair' })
  const roomAssetIds = new Set(assets.map(a => a.id))
  const attentionCount = history.filter(entry => roomAssetIds.has(entry.assetId) && (isOverdue(entry) || hasOutstandingLiability(entry) || (canEdit && awaitingInspection(entry)))).length
  const calibrationCount = assets.filter(a => lifecycleFlags(a, parseLocalDate(today)).calibrationDue).length
  const replacementCount = assets.filter(a => lifecycleFlags(a, parseLocalDate(today)).replacementRecommended).length
  const baseAssets = page === 'maintenance' ? assets.filter(a => flagged.includes(a) || a.status === 'In Transit / Out for Calibration') : page === 'borrowing' ? inUse : assets
  const isCalibrationDue = (a: Asset) => lifecycleFlags(a, parseLocalDate(today)).calibrationDue
  const matchesFilter = (a: Asset, f: Filter) => f === 'All equipment' || (f === 'Calibration Due' ? isCalibrationDue(a) : a.status === f)
  // Lifecycle & maintenance lists the most urgent equipment first: overdue returns, then calibration due (longest overdue first).
  const urgentRank = new Map(getUrgentAssets(assets, today).map((entry, index) => [entry.asset.id, index]))
  const filtered = baseAssets.filter(a => matchesFilter(a, filter) && `${a.id} ${a.name} ${a.model} ${a.manufacturer} ${a.serial} ${a.amoNumber ?? ''}`.toLowerCase().includes(query.toLowerCase()))
  if (page === 'maintenance') filtered.sort((a, b) => (urgentRank.get(a.id) ?? Infinity) - (urgentRank.get(b.id) ?? Infinity))
  const filters: Filter[] = page === 'maintenance' ? ['All equipment', 'Available', 'In Use', 'In Transit / Out for Calibration', 'Calibration Due'] : ['All equipment', 'Available', 'In Use', 'In Transit / Out for Calibration']
  const returnOverdue = (a: Asset) => a.status === 'In Transit / Out for Calibration' && !!a.estimatedReturn && calendarDaysUntil(a.estimatedReturn, parseLocalDate(today)) < 0
  const checkoutWarning = (a: Asset) => canEdit && a.status === 'Available' && isCalibrationDue(a)
  const shown = page === 'dashboard' && role !== 'auditor' && !query && filter === 'All equipment' ? filtered.slice(0, 6) : filtered
  const title = page === 'map' ? 'Room tracking' : page === 'dashboard' ? role === 'auditor' ? `${selectedRoom} compliance overview` : `${selectedRoom} overview` : page === 'equipment' ? 'Equipment inventory' : page === 'borrowing' ? 'Borrowing & returns' : page === 'overdue' ? 'Overdue & notices' : page === 'maintenance' ? 'Lifecycle & maintenance' : page === 'diagnostics' ? 'Diagnostics' : 'Accreditation & utilization reports'
  const subtitle = page === 'map' ? 'Equipment positions, shelf contents and movement in one workspace.' : page === 'dashboard' ? `${available.length} of ${assets.length} instruments available today${inUse.length ? ` · ${inUse.length} in use` : ''}.` : page === 'equipment' ? `${assets.length} serialized instruments in ${selectedRoom}.` : page === 'borrowing' ? 'Return equipment and keep its utilization history up to date.' : page === 'overdue' ? 'Late equipment, returns to inspect, and replacement or reimbursement notices.' : page === 'maintenance' ? 'Keep calibration schedules and equipment lifecycles on track.' : page === 'diagnostics' ? 'System health, version, recent errors and the error-code guide.' : 'Review and export the five-column laboratory utilization report.'

  function selectTerm(value: string) {
    setTerm(value)
    const ranges: Record<string, [string, string]> = { t1: ['2026-09-01', '2026-12-31'], t2: ['2027-01-01', '2027-04-30'], t3: ['2027-05-01', '2027-08-31'] }
    if (ranges[value]) { setFrom(ranges[value][0]); setTo(ranges[value][1]) }
  }
  async function downloadReport(format: 'csv' | 'pdf') {
    if (!canReport || rangeInvalid || reportError || reportLoading || exportingReport) return
    const generation = accessGeneration.current
    setExportingReport(format)
    try {
      const blob = await service.exportReport(role, from, to, selectedRoom, format)
      if (generation !== accessGeneration.current) return
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url; a.download = `LMS_${selectedRoom}_Utilization_${from}_${to}.${format}`
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setToast({ text: `Utilization ${format.toUpperCase()} report downloaded.` })
    } catch (cause) { if (generation === accessGeneration.current) setToast({ text: describeError(cause, 'Unable to export the report.'), error: true }) }
    finally { if (generation === accessGeneration.current) setExportingReport(null) }
  }

  if (sessionStatus === 'checking') return <div className="login-shell"><p className="session-working" role="status"><LoaderCircle className="mr-2 inline size-4 animate-spin" aria-hidden="true" />Checking laboratory access…</p></div>
  if (sessionStatus === 'locked') return closingSession ? <div className="login-shell"><p className="session-working" role="status">Closing laboratory session…</p></div> : closePending ? <div className="login-shell"><main className="login-card"><LockKeyhole className="mb-4 text-[#006a4e]" size={30} aria-hidden="true" /><h1>Laboratory workspace locked</h1><p className="login-message" role="alert">{sessionMessage}</p><Button className="login-submit" onClick={() => { void closeSession() }}>Retry closing session</Button></main></div> : <TechnicianLogin onSignIn={authenticate} message={sessionMessage} />

  return <div className={`shell ${navExpanded ? 'nav-expanded' : ''}`}>
    <div className="workbench-titlebar no-print"><span><PanelLeft size={15} /> DLSU · CpE</span><strong>Laboratory Management System</strong><span aria-hidden="true" /></div><a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:bg-white focus:p-3">Skip to content</a>
    {navExpanded && <button aria-label="Close navigation" className="sidebar-shade" onClick={() => setNavExpanded(false)} />}
    <aside className={`sidebar no-print ${navExpanded ? 'expanded' : 'collapsed'}`} aria-label="Workspace sidebar">
      <button className="sidebar-toggle" aria-label={navExpanded ? 'Collapse navigation' : 'Expand navigation'} aria-expanded={navExpanded} aria-controls="workspace-navigation" title={navExpanded ? 'Collapse navigation' : 'Expand navigation'} onClick={() => setNavExpanded(value => !value)}><PanelLeft size={20} /><span className="nav-label">Workspace</span></button>
      <nav id="workspace-navigation" aria-label="Main navigation">{nav.map(item => <button key={item.id} title={item.name} aria-label={item.name} className={`nav-item ${page === item.id ? 'active' : ''}`} onClick={() => navigate(item.id)} aria-current={page === item.id ? 'page' : undefined}><item.icon size={20} strokeWidth={1.65} /><span className="nav-label">{item.name}</span>{item.id === 'maintenance' && flagged.length > 0 && <span className="nav-count">{flagged.length}</span>}{item.id === 'overdue' && attentionCount > 0 && <span className="nav-count">{attentionCount}</span>}</button>)}</nav>
      {navExpanded
        ? <section className="sidebar-locations" aria-labelledby="locations-heading"><h2 id="locations-heading" className="sidebar-section-title">Locations</h2><LocationTree rooms={LABORATORIES} assets={allAssets} locations={locations} selection={treeSelection} onSelectRoom={room => { if (room !== selectedRoom) selectRoom(room) }} onSelectShelf={(room, shelf) => requestLocation(room, 'shelf', shelf.id)} onSelectAsset={selectTreeAsset} /></section>
        : <button className="nav-item sidebar-locations-entry" title="Locations" aria-label="Show locations" aria-expanded={false} onClick={() => setNavExpanded(true)}><ListTree size={20} strokeWidth={1.65} /></button>}
      <div className="sidebar-bottom"><div className="sidebar-role" role="group" aria-label="Role switcher"><div className="sidebar-role-heading nav-label"><span>View</span><span className="sidebar-role-meta">{role === 'auditor' ? 'Read-only compliance view' : role === 'student' ? `${selectedRoom} · Student terminal` : `${selectedRoom} · Signed in`}</span></div><div className="sidebar-role-buttons">{(['student', 'technician', 'auditor'] as Role[]).map(r => { const Icon = roleIcons[r]; return <button key={r} type="button" title={roleDescriptions[r]} aria-label={roleLabels[r]} className={`sidebar-role-button ${role === r ? 'selected' : ''}`} aria-pressed={role === r} onClick={() => switchRole(r)}><Icon size={16} aria-hidden="true" /><span className="nav-label">{roleLabels[r]}</span></button> })}</div></div><button className="session-action" title="Close lab session" aria-label="Close lab session" onClick={() => { void closeSession() }} disabled={closingSession}><LogOut size={19} /><span className="nav-label">Close lab session</span></button></div>
    </aside>
    <div className="workspace"><header className="topbar no-print"><div className="header-context flex items-center gap-3"><div className="breadcrumb"><span>Workspace</span><ChevronRight size={12} /><strong>{pages.find(p => p.id === page)?.name}</strong></div></div><div className="header-controls"><div className="room-switch"><label htmlFor="laboratory-room">Room</label><select id="laboratory-room" className="native-select" value={selectedRoom} onChange={e => selectRoom(e.target.value as LaboratoryRoom)}>{LABORATORIES.map(room => <option key={room} value={room}>{room}</option>)}</select></div></div></header>
      <main id="main-content" className={`page ${page === 'map' ? 'map-page' : ''}`}>
        <div className="page-heading"><div><h1>{title}</h1><p>{subtitle}</p></div><div className="page-tools">{canEdit && page === 'equipment' ? <Button onClick={() => setWorkflow({ type: 'add' })}><Plus size={15} /> Add equipment</Button> : page !== 'reports' ? <span className="date-label"><CalendarDays size={13} />{dateText(today)}</span> : null}</div></div>
        {page === 'diagnostics' && canEdit ? <DiagnosticsPage /> : loading ? <div className="skeleton-grid" role="status" aria-label="Loading laboratory records">{Array.from({ length: 6 }, (_, i) => <div key={i} className="skeleton-card" />)}</div> : loadError ? <div className="empty-state" role="alert"><h3>Unable to load records</h3><p>{loadError}</p><Button variant="outline" onClick={() => { void retryRecords() }}>Try again</Button>{canEdit && <Button variant="ghost" onClick={() => navigate('diagnostics')}>Open diagnostics</Button>}</div> : <>
          {page === 'dashboard' && <div className="stats-grid"><Stat title="Total equipment" value={assets.length} /><Stat title="Available" value={available.length} tone="good" /><Stat title="In use" value={inUse.length} /><Stat title={role === 'student' ? 'Out for calibration' : 'Needs attention'} value={role === 'student' ? inTransit.length : flagged.length} tone="warn" /></div>}
          {(page === 'dashboard' || page === 'maintenance') && canReport && flagged.length > 0 && <div className="maintenance-banner"><div className="flex items-center gap-3"><div className="banner-icon"><Wrench size={17} strokeWidth={1.7} /></div><div><div className="text-[12px] font-semibold text-[#6d754b]">Lifecycle & maintenance alerts</div><div className="banner-text">{calibrationCount} calibration due · {replacementCount} replacement recommended · {inTransit.length} out for calibration</div></div></div>{page !== 'maintenance' && <Button variant="ghost" className="h-8 shrink-0 text-[10px] text-[#81894d]" onClick={() => navigate('maintenance')}>Review alerts <ArrowRight size={13} /></Button>}</div>}
          {page === 'map' ? <RoomMap key={selectedRoom + role} room={selectedRoom} role={role} assets={assets} onInspect={asset => setWorkflow({ type: 'details', asset })} request={locationRequest} onSelectionChange={setMapSelection} onSnapshot={storeLocations} /> : page === 'overdue' && role !== 'auditor' ? <OverduePage role={role} assets={assets} history={history} onOpenWorkflow={setWorkflow} /> : page === 'reports' && canReport ? <>
            <div className="report-controls"><div><label htmlFor="report-term">Reporting period</label><select id="report-term" className="native-select" value={term} onChange={e => selectTerm(e.target.value)}><option value="custom">Custom date range</option><option value="t1">Term 1 · AY 2026–2027</option><option value="t2">Term 2 · AY 2026–2027</option><option value="t3">Term 3 · AY 2026–2027</option></select></div><div><label htmlFor="report-from">From</label><Input id="report-from" type="date" value={from} aria-invalid={rangeInvalid} onChange={e => { setTerm('custom'); setFrom(e.target.value) }} /></div><div><label htmlFor="report-to">To</label><Input id="report-to" type="date" value={to} aria-invalid={rangeInvalid} aria-describedby={rangeInvalid ? 'report-range-error' : undefined} onChange={e => { setTerm('custom'); setTo(e.target.value) }} /></div>{rangeInvalid && <p id="report-range-error" className="form-error col-span-full" role="alert"><AlertTriangle size={14} className="shrink-0" aria-hidden="true" />The end date ({dateText(to)}) is before the start date ({dateText(from)}). Choose an end date on or after the start date to view or export the report.</p>}<p className="col-span-full m-0 text-[9px] text-[#96a196]">Term presets use a sample academic calendar. Use a custom date range for your official term dates.</p></div>
            <div className="section-heading"><div><h2>Utilization report</h2><p>{reportRows.length} equipment records · Categorized hours for the selected period</p></div><div className="report-actions"><Button variant="outline" onClick={() => { void downloadReport('csv') }} disabled={rangeInvalid || reportLoading || !!reportError || !!exportingReport}>{exportingReport === 'csv' ? <LoaderCircle size={13} className="animate-spin" /> : <Download size={13} />} Export CSV</Button><Button onClick={() => { void downloadReport('pdf') }} disabled={rangeInvalid || reportLoading || !!reportError || !!exportingReport}>{exportingReport === 'pdf' ? <LoaderCircle size={13} className="animate-spin" /> : <FileText size={13} />} Export PDF</Button></div></div>
            <div className="print-only"><h1>Equipment Utilization Report</h1><p>De La Salle University · Laboratory Management System · {selectedRoom}</p><p>Period: {from} to {to} · Generated {dateText(today)}</p></div>
            {rangeInvalid ? null : reportError ? <div className="form-error" role="alert">{reportError}</div> : reportLoading ? <div className="loading" role="status"><LoaderCircle size={16} className="animate-spin" /> Preparing report…</div> : <div className="data-table-wrap"><table className="data-table report-table" aria-label="Utilization report"><thead><tr>{REPORT_COLUMNS.map(col => <th key={col} scope="col">{col}</th>)}</tr></thead><tbody>{reportRows.map((row, i) => <tr key={i}>{REPORT_COLUMNS.map(col => <td key={col}>{row[col]}</td>)}</tr>)}</tbody></table></div>}
          </> : <>
            {page !== 'equipment' && <div className="section-heading"><div><h2>{page === 'dashboard' ? role === 'auditor' ? 'Equipment compliance' : 'Equipment' : page === 'borrowing' ? 'Active checkouts' : 'Equipment requiring review'}</h2>{page === 'borrowing' ? <p>Select an asset to log its return, usage hours and condition.</p> : page === 'maintenance' ? <p>Three-year calibration and five-year replacement schedules.</p> : null}</div>{page === 'dashboard' && <Button variant="ghost" className="h-8 text-[10px] text-[#6b8975]" onClick={() => navigate(role === 'auditor' ? 'reports' : 'equipment')}>{role === 'auditor' ? 'View reports' : 'View inventory'}<ArrowUpRight size={13} /></Button>}</div>}
            <div className="toolbar"><div className="filter-tabs" aria-label="Filter equipment by status">{filters.map(f => <button key={f} className={`filter-tab ${f === 'Calibration Due' ? 'due-tab' : ''} ${filter === f ? 'active' : ''}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f === 'All equipment' ? 'All' : f === 'In Transit / Out for Calibration' ? 'Out for calibration' : f}<span>{baseAssets.filter(a => matchesFilter(a, f)).length}</span></button>)}</div><div className="toolbar-right flex items-center gap-3"><div className="search-wrap"><Search size={14} /><Input aria-label="Search equipment" placeholder="Search equipment, ID or model…" value={query} onChange={e => setQuery(e.target.value)} /></div>{page !== 'maintenance' && role !== 'auditor' && <div className="view-toggle" aria-label="Equipment layout"><button aria-label="Grid view" aria-pressed={layout === 'grid'} className={layout === 'grid' ? 'active' : ''} onClick={() => setLayout('grid')}><Grid2X2 size={14} /></button><button aria-label="List view" aria-pressed={layout === 'list'} className={layout === 'list' ? 'active' : ''} onClick={() => setLayout('list')}><List size={15} /></button></div>}</div></div>
            {shown.length === 0 ? <div className="empty-state"><Boxes className="mx-auto text-[#b0bfb3]" size={32} strokeWidth={1.3} /><h3>{page === 'borrowing' && !query ? 'No active checkouts' : 'No matching equipment'}</h3><p>{page === 'borrowing' && !query ? 'Equipment returns will appear here when an asset is in use.' : 'Try another search or change the status filter.'}</p><Button variant="outline" className="mt-4 text-xs" onClick={() => { setQuery(''); setFilter('All equipment'); if (page === 'borrowing') navigate('equipment') }}>Browse equipment</Button></div> : layout === 'list' || page === 'maintenance' || role === 'auditor' ? <div className="data-table-wrap"><table className="data-table" aria-label={page === 'maintenance' ? 'Maintenance equipment' : 'Equipment inventory'}><thead><tr><th>Equipment</th><th>Status</th><th>Purchased</th><th>Last calibration</th><th>Condition / alerts</th><th>{role === 'auditor' ? 'Details' : 'Actions'}</th></tr></thead><tbody>{shown.map((asset, i) => { const f = lifecycleFlags(asset); const isFlagged = canReport && (f.calibrationDue || f.replacementRecommended); const isOverdue = canReport && returnOverdue(asset); return <tr key={asset.id} className={isOverdue ? 'overdue-row' : isFlagged ? 'flagged-row' : ''} style={{ '--i': i } as CSSProperties}><td><div className="table-name">{asset.name}</div><div className="table-model">{asset.id} · {asset.manufacturer} {asset.model}</div></td><td><AssetStatusBadge status={asset.status} />{asset.status === 'In Transit / Out for Calibration' && <div className="mt-2"><ReturnCountdown asset={asset} /></div>}</td><td>{dateText(asset.purchasedOn)}</td><td>{dateText(asset.lastCalibratedOn)}</td><td><span className="table-condition">{asset.condition}</span>{canReport && <AlertBadges asset={asset} />}{canReport && f.calibrationDue && asset.status !== 'In Transit / Out for Calibration' && <div className="due-since">Due since {dateText(calibrationDueDate(asset))}</div>}</td><td><div className="flex items-center gap-2">{canEdit && page === 'maintenance' && asset.status === 'Available' ? <Button variant="outline" onClick={() => setWorkflow({ type: 'calibration', asset })}>Send for calibration</Button> : canEdit && asset.status === 'In Transit / Out for Calibration' && page === 'maintenance' ? <Button variant="outline" onClick={() => setWorkflow({ type: 'complete', asset })}>Complete calibration</Button> : <Button variant="outline" title={checkoutWarning(asset) ? 'Calibration Due: you will be asked to confirm before lending' : undefined} onClick={() => openAssetAction(asset)}>{checkoutWarning(asset) && <AlertTriangle size={13} className="due-icon" aria-label="Calibration Due" />}{actionLabel(asset)}</Button>}<Button variant="ghost" size="icon" aria-label={`View ${asset.id} details`} onClick={() => setWorkflow({ type: 'details', asset })}><Eye size={14} /></Button>{canEdit && page === 'equipment' && <Button variant="ghost" size="icon" aria-label={`Edit ${asset.id}`} onClick={() => setWorkflow({ type: 'edit', asset })}><Wrench size={14} /></Button>}{canEdit && page === 'equipment' && <Button variant="ghost" size="icon" aria-label={`Delete ${asset.id}`} onClick={() => setWorkflow({ type: 'delete', asset })}><Trash2 size={14} /></Button>}</div></td></tr> })}</tbody></table></div> : <div className="asset-grid">{shown.map((asset, i) => <article key={asset.id} className="asset-card" style={{ '--i': i } as CSSProperties}><div className="asset-card-top"><span className="asset-id">{asset.id}</span><button className="text-[#9aa99e] hover:text-[#006a4e]" aria-label={`View ${asset.id} details`} onClick={() => setWorkflow({ type: 'details', asset })}><ArrowUpRight size={15} /></button></div><div className="asset-visual"><AssetPhoto asset={asset} /></div><div className="asset-info"><h3>{asset.name}</h3><div className="asset-model">{asset.manufacturer} · {asset.model}</div><div className="mt-3"><AssetStatusBadge status={asset.status} /></div>{canReport && <AlertBadges asset={asset} />}{asset.status === 'In Transit / Out for Calibration' && <div className="mt-3"><ReturnCountdown asset={asset} /></div>}<div className="asset-meta"><span>{asset.condition}</span><span>Purchased {parseLocalDate(asset.purchasedOn).getFullYear()}</span></div></div><div className="asset-action"><Button variant={asset.status === 'Available' ? 'default' : 'secondary'} className={checkoutWarning(asset) ? 'due-checkout' : undefined} title={checkoutWarning(asset) ? 'Calibration Due: you will be asked to confirm before lending' : undefined} onClick={() => openAssetAction(asset)}>{checkoutWarning(asset) ? <AlertTriangle size={13} aria-label="Calibration Due" /> : asset.status === 'Available' ? <Plus size={13} /> : asset.status === 'In Use' ? <ArrowLeftRight size={13} /> : <Clock3 size={13} />}{actionLabel(asset)}</Button>{canEdit && page === 'equipment' && <div className="mt-2 flex gap-2"><Button variant="ghost" onClick={() => setWorkflow({type:'edit',asset})}>Edit details</Button><Button variant="ghost" className="text-[#b86e5e]" onClick={() => setWorkflow({type:'delete',asset})}><Trash2 size={12} />Delete</Button></div>}</div></article>)}</div>}
            {page === 'dashboard' && shown.length < filtered.length && <div className="mt-6 text-center"><Button variant="ghost" className="text-[11px] text-[#6f8a77]" onClick={() => navigate('equipment')}>View all {assets.length} instruments <ArrowRight size={13} /></Button></div>}
          </>}
        </>}
        <footer className="footer-note no-print"><span><LockKeyhole size={10} /> {canEdit ? 'Borrower codes are visible in the technician view. No student IDs are stored.' : 'Borrower codes are excluded from this view.'}</span></footer>
      </main>
    </div>
    <div className="workbench-status no-print"><span><Radio size={12} /> {selectedRoom} · {roleLabels[role]} workspace</span><StatusLight report={health.report} /></div>{!loading && !loadError && <UrgentPanel key={selectedRoom + (page === 'map' ? 'map' : 'general')} compact={page === 'map'} assets={assets} room={selectedRoom} today={today} onSelect={asset => setWorkflow({ type: 'details', asset })} onAction={canEdit ? (asset, action) => setWorkflow({ type: action, asset }) : undefined} />}
    <WorkflowDialogs workflow={workflow} onClose={() => setWorkflow(null)} onOpenWorkflow={setWorkflow} role={role} assets={allAssets} history={history} onSuccess={success} onRefresh={refresh} defaultRoom={selectedRoom} />
    <Dialog open={pendingRole !== null} onOpenChange={open => { if (!open) { loginAttempt.current += 1; void leaveTechnicianMode(); setPendingRole(null) } }}><DialogContent className="sm:max-w-[430px]"><DialogHeader><DialogTitle>Technician sign-in required</DialogTitle><DialogDescription>{pendingRole === 'auditor' ? 'Sign in as a technician to open the read-only compliance view.' : 'Re-enter technician credentials to manage equipment and view private student records.'}</DialogDescription></DialogHeader><TechnicianLogin compact onSignIn={authenticate} /></DialogContent></Dialog>
    {toast && <div key={toast.text} className={`toast-message no-print ${toast.error ? 'error' : ''}`} role="status">{toast.error ? <CircleAlert size={16} className="shrink-0" /> : <CheckCircle2 size={16} className="shrink-0 toast-icon-success" />}{toast.text}<button className="ml-3" aria-label="Dismiss notification" onClick={() => setToast(null)}><X size={13} /></button></div>}
  </div>
}

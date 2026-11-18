import { useCallback, useEffect, useState } from 'react'
import { Activity, ClipboardCopy, LoaderCircle, RefreshCw, Trash2 } from 'lucide-react'
import { Button } from './ui/button'
import { checkHealth, clearDiagnostics, onDiagnostics, recentDiagnostics, type HealthReport } from '@/lib/service'
import { ERROR_CODE_GUIDE } from '@/lib/diagnostics'
import './diagnostics.css'

type Light = 'ok' | 'down' | 'checking'
const lightOf = (report: HealthReport | null): Light => !report ? 'checking' : report.status === 'ok' ? 'ok' : 'down'
const lightText: Record<Light, string> = { ok: 'Online', down: 'Fault', checking: 'Checking…' }

/** Polls the public health check. Shared by the status bar, the sign-in screen and the Diagnostics page. */
export function useHealth(intervalMs = 60_000) {
  const [report, setReport] = useState<HealthReport | null>(null)
  const [busy, setBusy] = useState(false)
  const run = useCallback(async () => { setBusy(true); try { setReport(await checkHealth()) } finally { setBusy(false) } }, [])
  useEffect(() => {
    void run()
    const id = setInterval(() => { void run() }, intervalMs)
    const online = () => { void run() }
    window.addEventListener('online', online); window.addEventListener('offline', online)
    return () => { clearInterval(id); window.removeEventListener('online', online); window.removeEventListener('offline', online) }
  }, [run, intervalMs])
  return { report, busy, run }
}

function firstFault(report: HealthReport | null) { return report?.checks.find(check => !check.ok) }

/** Status "LED" for the bottom bar: green online, red fault with its code. */
export function StatusLight({ report }: { report: HealthReport | null }) {
  const light = lightOf(report), fault = firstFault(report)
  return <span className={`status-light ${light}`} title={fault ? `${fault.code}: ${fault.detail}` : 'API and database answered the health check.'} data-testid="status-light">
    <span className="status-dot" aria-hidden="true" />System {lightText[light]}{fault?.code ? ` · ${fault.code}` : report?.status === 'ok' ? ` · ${report.latencyMs} ms` : ''}{report?.version.commit ? ` · ${report.version.commit}` : ''}
  </span>
}

/** One-line status on the locked sign-in screen, so a failed sign-in can be told apart from a server fault. */
export function SignInStatus() {
  const { report } = useHealth(30_000)
  const fault = firstFault(report)
  if (!report) return null
  return <p className={`signin-status ${lightOf(report)}`} role="status"><span className="status-dot" aria-hidden="true" />{fault ? `System fault ${fault.code}: ${fault.detail}` : `System online · database ${report.checks.find(c => c.name === 'database')?.ms ?? '–'} ms`}</p>
}

export function DiagnosticsPage() {
  const { report, busy, run } = useHealth(30_000)
  const [events, setEvents] = useState(recentDiagnostics())
  const [copied, setCopied] = useState(false)
  useEffect(() => onDiagnostics(() => setEvents([...recentDiagnostics()])), [])
  const light = lightOf(report)
  async function copyReport() {
    const text = JSON.stringify({ generated: new Date().toISOString(), userAgent: navigator.userAgent, online: navigator.onLine, health: report, recentErrors: recentDiagnostics() }, null, 2)
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2500) } catch { setCopied(false) }
  }
  return <div className="diagnostics">
    <section className={`diag-card diag-summary ${light}`} aria-label="System status">
      <div className="diag-summary-head"><span className={`diag-led ${light}`} aria-hidden="true" /><div><h2>System {lightText[light]}</h2><p>{report ? `Last check ${new Date(report.time).toLocaleTimeString()} · round trip ${report.latencyMs} ms${report.requestId ? ` · Ref ${report.requestId}` : ''}` : 'Running the health check…'}</p></div>
        <div className="diag-actions"><Button variant="outline" onClick={() => { void run() }} disabled={busy}>{busy ? <LoaderCircle size={14} className="animate-spin" /> : <RefreshCw size={14} />} Run checks</Button><Button variant="outline" onClick={() => { void copyReport() }}><ClipboardCopy size={14} /> {copied ? 'Copied' : 'Copy diagnostic report'}</Button></div></div>
      <table className="data-table diag-table" aria-label="Health checks"><thead><tr><th>Check</th><th>Result</th><th>Time</th><th>Code</th><th>Detail</th></tr></thead><tbody>
        <tr><td>Browser network</td><td className={navigator.onLine ? 'ok' : 'bad'}>{navigator.onLine ? 'PASS' : 'FAIL'}</td><td>–</td><td>{navigator.onLine ? '' : 'NETWORK'}</td><td>{navigator.onLine ? 'The browser reports a network connection.' : 'The browser is offline.'}</td></tr>
        {report?.checks.map(check => <tr key={check.name}><td>{check.name === 'config' ? 'API configuration' : check.name === 'database' ? 'Database (Supabase)' : 'API reachable'}</td><td className={check.ok ? 'ok' : 'bad'}>{check.ok ? 'PASS' : 'FAIL'}</td><td>{check.ms !== undefined ? `${check.ms} ms` : '–'}</td><td>{check.code ?? ''}</td><td>{check.detail}</td></tr>)}
      </tbody></table>
    </section>
    <section className="diag-card" aria-label="Version"><h2>Version</h2><dl className="diag-version">{report && Object.entries(report.version).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}<div><dt>browser</dt><dd>{navigator.userAgent.match(/(Firefox|Edg|Chrome|Safari)\/[\d.]+/)?.[0] ?? 'unknown'}</dd></div></dl></section>
    <section className="diag-card" aria-label="Recent errors"><div className="diag-section-head"><h2><Activity size={15} /> Recent errors in this browser</h2><Button variant="ghost" onClick={clearDiagnostics} disabled={!events.length}><Trash2 size={14} /> Clear</Button></div>
      {events.length === 0 ? <p className="diag-empty">No errors recorded since this page was opened.</p> : <table className="data-table diag-table" aria-label="Recent errors"><thead><tr><th>Time</th><th>Request</th><th>HTTP</th><th>Code</th><th>Reference</th><th>Message</th></tr></thead><tbody>
        {events.map((event, index) => <tr key={`${event.at}-${index}`}><td>{new Date(event.at).toLocaleTimeString()}</td><td>{event.method} /api{event.route}</td><td>{event.status || '–'}</td><td>{event.code}</td><td>{event.requestId ?? '–'}</td><td>{event.message}</td></tr>)}
      </tbody></table>}
    </section>
    <section className="diag-card" aria-label="Error code guide"><h2>Error code guide</h2><table className="data-table diag-table"><thead><tr><th>Code</th><th>Raised by</th><th>Meaning</th><th>What to do</th></tr></thead><tbody>
      {ERROR_CODE_GUIDE.map(row => <tr key={row.code}><td><code>{row.code}</code></td><td>{row.where}</td><td>{row.meaning}</td><td>{row.action}</td></tr>)}
    </tbody></table><p className="diag-note">Every error message in the app ends with its code and a reference (Ref req_…). Search the reference in Vercel → Logs to find the server line with the route, status, duration and SQLSTATE.</p></section>
  </div>
}

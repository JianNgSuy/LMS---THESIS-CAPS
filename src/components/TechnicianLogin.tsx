import { useRef, useState, type FormEvent } from 'react'
import { AlertTriangle, ArrowRight, FlaskConical, LoaderCircle, LockKeyhole } from 'lucide-react'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Label } from './ui/label'
import './technician-login.css'

type TechnicianLoginProps = {
  onSignIn: (username: string, password: string) => Promise<void>
  message?: string
  compact?: boolean
}

export function TechnicianLogin({ onSignIn, message, compact = false }: TechnicianLoginProps) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const busyRef = useRef(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busyRef.current) return
    if (!username.trim() || !password) { setError('Enter your technician username and password.'); return }
    busyRef.current = true
    setBusy(true)
    setError('')
    try { await onSignIn(username, password); setPassword('') }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to sign in. Please try again.'); setPassword('') }
    finally { busyRef.current = false; setBusy(false) }
  }

  return <div className={compact ? 'technician-login compact' : 'login-shell'}>
    <div className={compact ? 'login-form-area' : 'login-card'}>
      {!compact && <><div className="login-mark"><FlaskConical size={25} aria-hidden="true" /></div><p className="login-eyebrow">De La Salle University · Computer Engineering</p><h1>Laboratory Management System</h1><p className="login-intro">A technician must unlock this laboratory browser before students can borrow equipment.</p></>}
      {message && <p className="login-message" role="status">{message}</p>}
      <form noValidate onSubmit={(event) => { void submit(event) }}>
        <div className="form-field"><Label htmlFor="technician-username">Technician username</Label><Input id="technician-username" autoFocus autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} placeholder="technician" disabled={busy} required /></div>
        <div className="form-field"><Label htmlFor="technician-password">Password</Label><Input id="technician-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} disabled={busy} required /></div>
        {error && <p className="form-error" role="alert"><AlertTriangle className="size-4" aria-hidden="true" />{error}</p>}
        <Button className="login-submit" type="submit" disabled={busy}>{busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <LockKeyhole className="size-4" aria-hidden="true" />}{busy ? 'Signing in…' : compact ? 'Sign in as technician' : 'Sign in & unlock laboratory'}{!busy && <ArrowRight className="size-4" aria-hidden="true" />}</Button>
      </form>
      <p className="temporary-access">Temporary test access: <strong>technician</strong> / <strong>technician</strong></p>
      {!compact && <p className="login-footer">V313 & V302A · Laboratory Equipment Room · Equipment management & room tracking</p>}
    </div>
  </div>
}

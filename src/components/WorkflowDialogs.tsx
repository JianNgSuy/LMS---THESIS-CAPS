import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { AlertTriangle, ArrowRight, CalendarDays, Check, LoaderCircle, Package, Upload, Wrench, X } from 'lucide-react'
import { BORROWING_AGREEMENT, CATEGORIES, CONDITIONS, DEFAULT_RETURN_REMARKS, DEFAULT_STUDENT_RETURN_REMARKS, returnRemarks, LABORATORIES, LIABILITY_STATUSES, RETURN_BEFORE_CLASS_END_MINUTES, addDaysISO, awaitingInspection, classEndToday, dueFromClassEnd, hasOutstandingLiability, isOverdue, calendarDaysUntil, calibrationDueDate, durationToHours, formatDuration, isValidBorrowerCode, lifecycleFlags, localDateISO, maxReturnHours, parseLocalDate, BORROWER_CODE_MESSAGE, type Asset, type Category, type Condition, type LaboratoryRoom, type Liability, type Role, type TechnicianUsage, type Usage } from '../lib/domain'
import { describeError, errorReference, isConnectionError, service } from '../lib/service'
import { PHOTO_ACCEPT, normalizeEquipmentPhoto } from '../lib/photo'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { Textarea } from './ui/textarea'
import { AssetStatusBadge } from './AssetStatusBadge'
import { AssetPhoto } from './AssetPhoto'

export type Workflow = { type: 'checkout' | 'return' | 'calibration' | 'complete' | 'edit' | 'delete' | 'details'; asset: Asset } | { type: 'inspect'; asset: Asset; usage: Usage | TechnicianUsage } | { type: 'add' } | null

type WorkflowDialogsProps = {
  workflow: Workflow
  onClose: () => void
  /** Replaces the open dialog with another workflow, e.g. Send for calibration from a checkout warning. */
  onOpenWorkflow?: (workflow: Workflow) => void
  role: Role
  assets: Asset[]
  history: (Usage | TechnicianUsage)[]
  onSuccess: (message: string) => Promise<void>
  /** Reloads assets and history so the screen matches the database. */
  onRefresh?: () => Promise<void>
  defaultRoom?: LaboratoryRoom
}

const titles = {
  checkout: 'Quick checkout',
  return: 'Return equipment',
  calibration: 'Send for calibration',
  complete: 'Complete calibration',
  edit: 'Edit equipment',
  delete: 'Delete equipment',
  details: 'Equipment details',
  inspect: 'Inspect returned equipment',
  add: 'Add equipment',
}

const descriptions = {
  checkout: 'Enter your borrower code and class end time, accept the borrowing agreement, then choose a category to confirm checkout.',
  return: 'Record how long the equipment was used. A technician checks its condition after you return it.',
  calibration: 'Choose when the equipment is due back so the laboratory can track its return.',
  complete: 'Confirm this equipment has returned and record its calibration date.',
  edit: 'Keep the inventory and lifecycle records accurate.',
  delete: 'Remove this unit from the active laboratory inventory.',
  details: 'Equipment information, lifecycle dates, and utilization history.',
  inspect: 'Check the returned unit, record its condition, and tell the student if a replacement or reimbursement is needed.',
  add: 'Register a serialized laboratory asset. New equipment starts as Available.',
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat('en-PH', { month: 'short', day: 'numeric', year: 'numeric' }).format(parseLocalDate(value))
}

function formatTimestamp(value: string) {
  return new Intl.DateTimeFormat('en-PH', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value))
}

export function WorkflowDialogs(props: WorkflowDialogsProps) {
  if (!props.workflow) return null
  const key = `${props.workflow.type}-${'asset' in props.workflow ? props.workflow.asset.id : `new-${props.defaultRoom ?? 'V313'}`}${props.workflow.type === 'inspect' ? `-${props.workflow.usage.id}` : ''}`
  return <WorkflowDialog key={key} {...props} workflow={props.workflow} />
}

function WorkflowDialog({ workflow, onClose, onOpenWorkflow, role, assets, history, onSuccess, onRefresh, defaultRoom = 'V313' }: WorkflowDialogsProps & { workflow: NonNullable<Workflow> }) {
  const asset = 'asset' in workflow ? workflow.asset : undefined
  const inspectUsage = workflow.type === 'inspect' ? workflow.usage : undefined
  const today = localDateISO()
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const cancelledRef = useRef(false)
  const [error, setError] = useState('')
  const [borrowerId, setBorrowerId] = useState('')
  const [usedHours, setUsedHours] = useState('')
  const [usedMinutes, setUsedMinutes] = useState('')
  const [condition, setCondition] = useState<Condition>(inspectUsage?.inspectedAt ? inspectUsage.condition : asset?.condition ?? 'Serviceable / Good')
  const [classEnd, setClassEnd] = useState('')
  const [askClassEnd, setAskClassEnd] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [liability, setLiability] = useState<Liability>(inspectUsage?.liability ?? 'None')
  const [liabilityNotes, setLiabilityNotes] = useState(inspectUsage?.liabilityNotes ?? '')
  const [remarks, setRemarks] = useState('')
  const [transitStart, setTransitStart] = useState(today)
  const [customReturn, setCustomReturn] = useState('')
  const [returnChoice, setReturnChoice] = useState<number | 'custom' | null>(null)
  const [showTransitStart, setShowTransitStart] = useState(false)
  const [calibrationDate, setCalibrationDate] = useState(today)
  const [confirmed, setConfirmed] = useState(false)
  const photoInputRef = useRef<HTMLInputElement>(null)
  const photoRequestRef = useRef(0)
  const photoProcessingRef = useRef(false)
  const [photoProcessing, setPhotoProcessing] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const [draft, setDraft] = useState<Asset>(() => asset ? { ...asset } : {
    id: '', name: '', model: '', manufacturer: '', serial: '', amoNumber: '', room: defaultRoom, purchasedOn: today,
    lastCalibratedOn: today, status: 'Available', condition: 'Serviceable / Good', remarks: '',
  })
  useEffect(() => () => { photoRequestRef.current += 1 }, [])

  const canBorrow = role === 'student' || role === 'technician'
  const canManage = role === 'technician'
  const denied = workflow.type !== 'details' && ((workflow.type === 'checkout' || workflow.type === 'return') ? !canBorrow : !canManage)
  const updateDraft = <K extends keyof Asset,>(key: K, value: Asset[K]) => setDraft((previous) => ({ ...previous, [key]: value }))

  async function uploadPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || busyRef.current || photoProcessingRef.current) return
    const request = ++photoRequestRef.current
    photoProcessingRef.current = true
    setPhotoProcessing(true)
    setPhotoError('')
    try {
      const photoDataUrl = await normalizeEquipmentPhoto(file)
      if (request === photoRequestRef.current) updateDraft('photoDataUrl', photoDataUrl)
    } catch (cause) {
      if (request === photoRequestRef.current) setPhotoError(cause instanceof Error ? cause.message : 'This photo could not be processed. Choose another image.')
    } finally {
      if (request === photoRequestRef.current) {
        photoProcessingRef.current = false
        setPhotoProcessing(false)
      }
    }
  }

  function removePhoto() {
    updateDraft('photoDataUrl', undefined)
    setPhotoError('')
    if (photoInputRef.current) photoInputRef.current.value = ''
  }

  async function perform(action: () => Promise<void>, success: string) {
    if (busyRef.current || photoProcessingRef.current) return
    if (denied) {
      setError('Your selected role cannot perform this action.')
      return
    }
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await action()
      if (cancelledRef.current) { void onRefresh?.().catch(() => undefined); return }
      await onSuccess(success)
      onClose()
    } catch (cause) {
      if (cancelledRef.current) { void onRefresh?.().catch(() => undefined); return }
      if (isConnectionError(cause) && workflow.type !== 'details') {
        // The server may have saved the change before the connection failed: reload so the screen matches the database.
        const refreshed = await onRefresh?.().then(() => true, () => false)
        setError(`${(cause as Error).message} (${errorReference(cause)}) The change may already be saved${refreshed ? '; the equipment list has been refreshed, so check its status before trying again' : ', so check the equipment status before trying again'}.`)
      } else setError(describeError(cause, 'This action could not be completed. Please try again.'))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  function submitCheckout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!asset) return
    if (!borrowerId.trim()) { setError('Enter your borrower code to continue.'); return }
    if (!isValidBorrowerCode(borrowerId)) { setError(BORROWER_CODE_MESSAGE); return }
    if (!agreed) { setError('Read and accept the borrowing agreement to continue.'); return }
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
    const selected = submitter?.value || 'Instructional'
    const category = CATEGORIES.includes(selected as Category) ? selected as Category : 'Instructional'
    if (category !== 'Instructional') {
      void perform(() => service.checkout(role, { assetId: asset.id, borrowerId, category, acknowledged: agreed }), `${asset.id} checked out for ${category.toLowerCase()} use.`)
      return
    }
    // Instructional use is tied to a class, so only then ask when the class ends (due 15 minutes before).
    const classEndsAt = classEndToday(classEnd)
    if (!classEndsAt) { setAskClassEnd(true); setError(askClassEnd ? 'Enter the time your class ends.' : ''); return }
    if ((dueFromClassEnd(classEndsAt)?.getTime() ?? 0) <= Date.now()) { setError(`Equipment is due ${RETURN_BEFORE_CLASS_END_MINUTES} minutes before your class ends. Choose a class end time at least ${RETURN_BEFORE_CLASS_END_MINUTES} minutes from now.`); return }
    const dueText = new Intl.DateTimeFormat('en-PH', { hour: 'numeric', minute: '2-digit' }).format(dueFromClassEnd(classEndsAt)!)
    void perform(() => service.checkout(role, { assetId: asset.id, borrowerId, category, classEndsAt, acknowledged: agreed }), `${asset.id} checked out for instructional use. Return it by ${dueText}.`)
  }

  function submitReturn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!asset) return
    const wholeNumber = /^\d+$/
    const hourText = usedHours.trim() || '0'
    const minuteText = usedMinutes.trim() || '0'
    if (!wholeNumber.test(hourText) || !wholeNumber.test(minuteText)) { setError('Enter the time used as whole hours and minutes (HH:MM).'); return }
    if (Number(minuteText) > 59) { setError('Minutes must be from 00 to 59.'); return }
    const utilizedHours = durationToHours(Number(hourText), Number(minuteText))
    if (utilizedHours < 0.01) { setError('Enter at least 1 minute of time used.'); return }
    const openUsage = history.find((entry) => entry.assetId === asset.id && !entry.returnedAt)
    if (openUsage) { const limit = maxReturnHours(openUsage.checkedOutAt); if (utilizedHours > limit) { setError(`Time used cannot be more than the time since checkout (at most ${formatDuration(limit)}).`); return } }
    // Blank remarks are replaced with a default (by condition for technicians; a neutral one for students).
    const savedRemarks = returnRemarks(role === 'technician' ? condition : null, remarks)
    void perform(() => service.returnAsset(role, { assetId: asset.id, hours: utilizedHours, ...(role === 'technician' ? { condition } : {}), remarks: savedRemarks }), `${asset.id} returned. ${formatDuration(utilizedHours)} (${utilizedHours} utilized hours) recorded.${role === 'technician' ? '' : ' A technician will inspect it.'}`)
  }

  function submitInspect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!asset || !inspectUsage) return
    if ((liability === 'Replacement required' || liability === 'Reimbursement required') && !liabilityNotes.trim()) { setError('Describe the damage and what the student must replace or pay.'); return }
    void perform(() => service.inspectReturn(role, { usageId: inspectUsage.id, condition, liability, notes: liabilityNotes }), `${asset.id} inspected: ${condition}${liability === 'None' ? '' : ` · ${liability}`}.`)
  }

  // Calibration dates: the return date is computed from the chosen period; errors show live instead of blocking the date picker.
  const estimatedReturn = returnChoice === 'custom' ? customReturn : returnChoice && transitStart ? addDaysISO(transitStart, returnChoice) : ''
  const transitStartError = transitStart && transitStart > today ? 'Transit start cannot be in the future.' : ''
  const returnRangeError = estimatedReturn && transitStart && estimatedReturn < transitStart ? 'The estimated return date is before the transit start date. Choose a later return date.' : ''
  const completeDateError = !calibrationDate ? '' : calibrationDate > today ? 'The calibration date cannot be in the future.' : asset?.transitStart && calibrationDate < asset.transitStart ? `The calibration date cannot be before the transit start date (${formatDate(asset.transitStart)}).` : ''
  const editTransitError = draft.status === 'In Transit / Out for Calibration' && draft.transitStart && draft.estimatedReturn && draft.estimatedReturn < draft.transitStart ? 'The estimated return date is before the transit start date.' : ''

  function submitCalibration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!asset) return
    if (!transitStart) { setError('Enter the transit start date.'); return }
    if (!estimatedReturn) { setError('Choose when the equipment is due back.'); return }
    if (transitStartError || returnRangeError) { setError(transitStartError || returnRangeError); return }
    void perform(() => service.sendForCalibration(role, { assetId: asset.id, transitStart, estimatedReturn }), `${asset.id} marked out for calibration, due back ${formatDate(estimatedReturn)}.`)
  }

  function submitComplete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!asset) return
    if (!calibrationDate) { setError('Enter the completed calibration date.'); return }
    if (completeDateError) { setError(completeDateError); return }
    if (!confirmed) { setError('Confirm that the unit has returned and its calibration is complete.'); return }
    void perform(() => service.completeCalibration(role, asset.id, calibrationDate), `${asset.id} calibration completed. Equipment is available.`)
  }

  function submitAsset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (photoProcessingRef.current) return
    for (const [key, label] of [['id', 'Asset ID'], ['name', 'Equipment name'], ['model', 'Model'], ['manufacturer', 'Manufacturer'], ['serial', 'Product serial number']] as const) {
      if (!draft[key].trim()) { setError(`${label} is required.`); return }
    }
    if (workflow.type === 'add' && !draft.amoNumber?.trim()) { setError('DLSU AMO serial number is required.'); return }
    if (workflow.type === 'add' && assets.some((entry) => entry.id.toLowerCase() === draft.id.trim().toLowerCase())) {
      setError('This asset ID already exists. Enter a unique ID.'); return
    }
    if (!draft.purchasedOn || !draft.lastCalibratedOn) { setError('Purchase and last calibration dates are required.'); return }
    if (draft.purchasedOn > today || draft.lastCalibratedOn > today) { setError('Purchase and calibration dates cannot be in the future.'); return }
    if (editTransitError) { setError(editTransitError); return }
    void perform(() => service.saveAsset(role, draft), `${draft.id.trim()} ${workflow.type === 'add' ? 'added to inventory' : 'updated'}.`)
  }

  function cancel() {
    if (busyRef.current) cancelledRef.current = true
    onClose()
  }

  const footer = (label: string, destructive = false, blocked = false) => (
    <div className="form-footer">
      <Button type="button" variant="outline" onClick={cancel}>Cancel</Button>
      <Button type="submit" variant={destructive ? 'destructive' : 'default'} disabled={busy || photoProcessing || blocked}>
        {busy || photoProcessing ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : destructive ? <AlertTriangle className="size-4" aria-hidden="true" /> : <Check className="size-4" aria-hidden="true" />}
        {busy ? 'Saving…' : photoProcessing ? 'Preparing photo…' : label}
      </Button>
    </div>
  )
  const fieldError = (id: string, message: string) => message ? <p id={id} className="form-error" role="alert"><AlertTriangle className="size-4 shrink-0" aria-hidden="true" />{message}</p> : null
  const errorMessage = error ? <p id="workflow-error" className="form-error" role="alert"><AlertTriangle className="size-4 shrink-0" aria-hidden="true" />{error}</p> : null
  const assetHistory = asset ? history.filter((entry) => entry.assetId === asset.id).sort((a, b) => b.checkedOutAt.localeCompare(a.checkedOutAt)) : []
  const flags = asset ? lifecycleFlags(asset) : null
  const openCheckout = asset?.status === 'In Use' ? assetHistory.find((entry) => !entry.returnedAt) : undefined

  return (
    <Dialog open onOpenChange={(open) => { if (!open) cancel() }}>
      <DialogContent className={`max-h-[90vh] overflow-y-auto ${workflow.type === 'details' ? 'sm:max-w-[620px]' : 'sm:max-w-[520px]'}`} onPointerDownOutside={(event) => { if (busyRef.current) event.preventDefault() }}>
        <DialogHeader>
          <DialogTitle>{titles[workflow.type]}</DialogTitle>
          <DialogDescription>{descriptions[workflow.type]}</DialogDescription>
        </DialogHeader>

        {asset && <div className="asset-summary">
          <div className="asset-summary-icon"><Package className="size-5" aria-hidden="true" /></div>
          <div><strong>{asset.name}</strong><span>{asset.id}{asset.amoNumber ? ` · AMO ${asset.amoNumber}` : ''} · {asset.manufacturer} {asset.model} · {asset.room}</span></div>
          <AssetStatusBadge status={asset.status} />
        </div>}

        {denied ? <p className="form-error" role="alert">Your selected role has read-only access to this workflow.</p> : <>
          {workflow.type === 'checkout' && <form noValidate onSubmit={submitCheckout} aria-describedby={error ? 'workflow-error' : undefined}>
            {asset && role === 'technician' && flags?.calibrationDue && <div className="calibration-warning" role="alert">
              <AlertTriangle className="size-5 shrink-0" aria-hidden="true" />
              <div>
                <strong>This unit is due for calibration</strong>
                <p>Its three-year calibration interval ended on {formatDate(calibrationDueDate(asset))}. You can still lend it, or send it for calibration instead.</p>
                {onOpenWorkflow && <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenWorkflow({ type: 'calibration', asset })}><Wrench className="size-4" aria-hidden="true" />Send for calibration instead</Button>}
              </div>
            </div>}
            <div className="form-field">
              <Label htmlFor="checkout-borrower">Borrower code</Label>
              <Input id="checkout-borrower" autoFocus autoComplete="off" placeholder="e.g. K7Q2MX" maxLength={6} value={borrowerId} onChange={(event) => setBorrowerId(event.target.value)} disabled={busy} required aria-invalid={Boolean(error)} />
              <p className="field-hint">Use the six-character code on your borrowing form. It is visible only to laboratory technicians. No student ID is asked for or stored.</p>
            </div>
            <div className="borrowing-agreement" role="note">
              <strong>Borrowing agreement</strong>
              <p>{BORROWING_AGREEMENT}</p>
              <label className="confirmation-check" htmlFor="checkout-agree"><input id="checkout-agree" type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} disabled={busy} /><span>I have read and accept the borrowing agreement.</span></label>
            </div>
            <div className="form-field">
              <Label>Choose a category to confirm checkout</Label>
              <div className="category-selector" role="group" aria-label="Usage category and checkout confirmation">
                {CATEGORIES.map((category) => <Button key={category} type="submit" name="category" value={category} variant="outline" disabled={busy} className="category-option">
                  <span>{category}</span>{busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <ArrowRight className="size-4" aria-hidden="true" />}
                </Button>)}
              </div>
              <p className="field-hint">{askClassEnd ? 'Enter your class end time, then choose Instructional again to confirm.' : 'Pressing Enter confirms Instructional use.'}</p>
            </div>
            {askClassEnd && <div className="form-field class-end-prompt">
              <Label htmlFor="checkout-class-end">Instructional use: when does your class end?</Label>
              <Input id="checkout-class-end" type="time" autoFocus value={classEnd} onChange={(event) => setClassEnd(event.target.value)} disabled={busy} required />
              <p className="field-hint">{classEndToday(classEnd) ? <>Return by <strong>{new Intl.DateTimeFormat('en-PH', { hour: 'numeric', minute: '2-digit' }).format(dueFromClassEnd(classEndToday(classEnd)!)!)}</strong>, {RETURN_BEFORE_CLASS_END_MINUTES} minutes before your class ends (student handbook).</> : `Equipment is due back ${RETURN_BEFORE_CLASS_END_MINUTES} minutes before your class ends (student handbook).`}</p>
            </div>}
            {errorMessage}
          </form>}

          {workflow.type === 'return' && <form noValidate onSubmit={submitReturn} aria-describedby={error ? 'workflow-error' : undefined}>
            <div className="field-grid">
              <div className="form-field"><Label htmlFor="return-hours">Time used (HH:MM)</Label><div className="duration-input" role="group" aria-label="Time used, hours and minutes"><Input id="return-hours" autoFocus type="number" inputMode="numeric" min="0" step="1" placeholder="0" aria-label="Hours used" value={usedHours} onChange={(event) => setUsedHours(event.target.value)} disabled={busy} /><span aria-hidden="true">:</span><Input id="return-minutes" type="number" inputMode="numeric" min="0" max="59" step="5" placeholder="00" aria-label="Minutes used" value={usedMinutes} onChange={(event) => setUsedMinutes(event.target.value)} onBlur={() => { if (/^\d$/.test(usedMinutes)) setUsedMinutes(usedMinutes.padStart(2, '0')) }} disabled={busy} /></div><div className="duration-presets" aria-label="Common durations">{[[0, 15], [0, 30], [1, 0], [2, 0], [3, 0]].map(([h, m]) => <button key={`${h}:${m}`} type="button" className="duration-preset" disabled={busy} onClick={() => { setUsedHours(String(h)); setUsedMinutes(String(m).padStart(2, '0')) }}>{h}:{String(m).padStart(2, '0')}</button>)}</div>{openCheckout && <p className="field-hint">Out since {formatTimestamp(openCheckout.checkedOutAt)}. Up to {formatDuration(maxReturnHours(openCheckout.checkedOutAt))} can be recorded.</p>}</div>
              {role === 'technician' ? <div className="form-field"><Label htmlFor="return-condition">Condition after inspection</Label><select id="return-condition" className="native-select" value={condition} onChange={(event) => setCondition(event.target.value as Condition)} disabled={busy}>{CONDITIONS.map((value) => <option key={value}>{value}</option>)}</select><p className="field-hint">Recording the condition here marks the return as inspected.</p></div>
                : <div className="form-field"><Label>Condition</Label><p className="field-hint">Hand the equipment to the laboratory technician. They inspect it and record its condition. If it is damaged, you will see the replacement or reimbursement details under Overdue &amp; notices.</p></div>}
            </div>
            <div className="form-field"><Label htmlFor="return-remarks">Return remarks <span className="font-normal">(optional)</span></Label><Textarea id="return-remarks" placeholder="Anything the technician should know, e.g. a loose cable…" value={remarks} onChange={(event) => setRemarks(event.target.value)} disabled={busy} rows={3} aria-describedby="return-remarks-hint" /><p id="return-remarks-hint" className="field-hint">If left blank, this is saved: “{role === 'technician' ? DEFAULT_RETURN_REMARKS[condition] : DEFAULT_STUDENT_RETURN_REMARKS}”</p></div>
            {errorMessage}{footer('Confirm return')}
          </form>}

          {workflow.type === 'inspect' && inspectUsage && <form noValidate onSubmit={submitInspect} aria-describedby={error ? 'workflow-error' : undefined}>
            <p className="field-hint">Checked out {formatTimestamp(inspectUsage.checkedOutAt)}{inspectUsage.returnedAt ? ` · returned ${formatTimestamp(inspectUsage.returnedAt)}` : ''} · {inspectUsage.category}{'borrowerId' in inspectUsage ? ` · Borrower code ${inspectUsage.borrowerId}` : ''}</p>
            {inspectUsage.remarks && <p className="field-hint">Return remarks: {inspectUsage.remarks}</p>}
            <div className="field-grid">
              <div className="form-field"><Label htmlFor="inspect-condition">Condition after inspection</Label><select id="inspect-condition" className="native-select" value={condition} onChange={(event) => setCondition(event.target.value as Condition)} disabled={busy}>{CONDITIONS.map((value) => <option key={value}>{value}</option>)}</select></div>
              <div className="form-field"><Label htmlFor="inspect-liability">Replacement / reimbursement</Label><select id="inspect-liability" className="native-select" value={liability} onChange={(event) => setLiability(event.target.value as Liability)} disabled={busy}>{LIABILITY_STATUSES.map((value) => <option key={value}>{value}</option>)}</select></div>
            </div>
            <div className="form-field"><Label htmlFor="inspect-notes">Notes for the student</Label><Textarea id="inspect-notes" rows={3} placeholder="e.g. Cracked probe tip. Replace with the same model or pay ₱850 at the cashier." value={liabilityNotes} onChange={(event) => setLiabilityNotes(event.target.value)} disabled={busy} /><p className="field-hint">Students can read these notes on the Overdue &amp; notices page, next to the equipment. Their borrower code is not shown there.</p></div>
            {errorMessage}{footer('Save inspection')}
          </form>}

          {workflow.type === 'calibration' && <form noValidate onSubmit={submitCalibration} aria-describedby={error ? 'workflow-error' : undefined}>
            <div className="form-field">
              <Label id="return-in-label">Due back in</Label>
              <div className="return-choices" role="radiogroup" aria-labelledby="return-in-label">
                {([[7, '1 week'], [14, '2 weeks'], [28, '4 weeks'], ['custom', 'Pick a date']] as const).map(([value, label]) => <button key={label} type="button" role="radio" aria-checked={returnChoice === value} className={`return-choice ${returnChoice === value ? 'selected' : ''}`} disabled={busy} onClick={() => { setReturnChoice(value); setError(''); if (value === 'custom' && !customReturn && transitStart) setCustomReturn(addDaysISO(transitStart, 14)) }}>{label}</button>)}
              </div>
              {returnChoice === 'custom' && <div className="mt-3"><Label htmlFor="estimated-return">Estimated return date</Label><Input id="estimated-return" type="date" value={customReturn} aria-invalid={Boolean(returnRangeError)} aria-describedby={returnRangeError ? 'return-range-error' : undefined} onChange={(event) => setCustomReturn(event.target.value)} disabled={busy} required /></div>}
              {estimatedReturn && !returnRangeError && <p className="due-back"><CalendarDays className="size-4 shrink-0" aria-hidden="true" />Due back <strong>{new Intl.DateTimeFormat('en-PH', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(parseLocalDate(estimatedReturn))}</strong>{transitStart && <span>({calendarDaysUntil(estimatedReturn, parseLocalDate(transitStart))} days after transit start)</span>}</p>}
              {fieldError('return-range-error', returnRangeError)}
            </div>
            {showTransitStart
              ? <div className="form-field"><Label htmlFor="transit-start">Transit start date</Label><Input id="transit-start" type="date" value={transitStart} aria-invalid={Boolean(transitStartError)} onChange={(event) => setTransitStart(event.target.value)} disabled={busy} required />{fieldError('transit-start-error', transitStartError)}</div>
              : <p className="field-hint">Transit starts today, {formatDate(transitStart)}. <button type="button" className="link-button" disabled={busy} onClick={() => setShowTransitStart(true)}>Change start date</button></p>}
            <p className="field-hint">This equipment will be unavailable for checkout until its calibration is completed.</p>
            {errorMessage}{footer('Send for calibration', false, !estimatedReturn || Boolean(returnRangeError || transitStartError))}
          </form>}

          {workflow.type === 'complete' && <form noValidate onSubmit={submitComplete} aria-describedby={error ? 'workflow-error' : undefined}>
            <div className="form-field"><Label htmlFor="calibration-date">Completed calibration date</Label><Input id="calibration-date" type="date" value={calibrationDate} aria-invalid={Boolean(completeDateError)} onChange={(event) => setCalibrationDate(event.target.value)} disabled={busy} required />{fieldError('calibration-date-error', completeDateError)}</div>
            <label className="confirmation-check" htmlFor="calibration-confirm"><input id="calibration-confirm" type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} disabled={busy} /><span>I confirm this unit has returned to {asset?.room} and its calibration is complete.</span></label>
            {errorMessage}{footer('Complete calibration', false, Boolean(completeDateError))}
          </form>}

          {(workflow.type === 'add' || workflow.type === 'edit') && <form noValidate onSubmit={submitAsset} aria-describedby={error ? 'workflow-error' : undefined}>
            <div className="form-field">
              <Label>Equipment photo <span className="font-normal">(optional)</span></Label>
              <div className="photo-editor">
                <AssetPhoto asset={draft} className="photo-editor-preview" />
                <div className="photo-editor-controls">
                  <input ref={photoInputRef} className="photo-input" type="file" accept={PHOTO_ACCEPT} aria-label="Upload equipment photo" onChange={(event) => { void uploadPhoto(event) }} disabled={busy || photoProcessing} />
                  <Button type="button" variant="outline" disabled={busy || photoProcessing} onClick={() => photoInputRef.current?.click()}><Upload className="size-4" aria-hidden="true" />{draft.photoDataUrl ? 'Change photo' : 'Upload photo'}</Button>
                  {draft.photoDataUrl && <Button type="button" variant="ghost" disabled={busy || photoProcessing} onClick={removePhoto}><X className="size-4" aria-hidden="true" />Remove</Button>}
                  <p className="field-hint">JPG, PNG, WebP, GIF, AVIF, or BMP · up to 10 MB.<br />Photos are resized automatically to fit the equipment frame.</p>
                </div>
              </div>
              {photoProcessing && <p className="photo-status" role="status"><LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />Preparing photo…</p>}
              {photoError && <p className="form-error photo-error" role="alert">{photoError}</p>}
            </div>
            <div className="field-grid">
              <div className="form-field"><Label htmlFor="asset-id">Asset ID</Label><Input id="asset-id" autoFocus={workflow.type === 'add'} readOnly={workflow.type === 'edit'} value={draft.id} placeholder={`${draft.room}-011`} onChange={(event) => updateDraft('id', event.target.value)} disabled={busy} required /></div>
              <div className="form-field"><Label htmlFor="asset-amo">DLSU AMO serial number</Label><Input id="asset-amo" value={draft.amoNumber ?? ''} placeholder="From the AMO sticker" onChange={(event) => updateDraft('amoNumber', event.target.value)} disabled={busy} required={workflow.type === 'add'} /></div>
              <div className="form-field col-span-full"><Label htmlFor="asset-serial">Product serial number</Label><Input id="asset-serial" value={draft.serial} placeholder="Manufacturer serial on the unit" onChange={(event) => updateDraft('serial', event.target.value)} disabled={busy} required /></div>
            </div>
            <div className="form-field"><Label htmlFor="asset-name">Equipment name</Label><Input id="asset-name" value={draft.name} placeholder="Digital Storage Oscilloscope" onChange={(event) => updateDraft('name', event.target.value)} disabled={busy} required /></div>
            <div className="form-field"><Label htmlFor="asset-room">Laboratory room</Label><select id="asset-room" className="native-select" value={draft.room} onChange={(event) => updateDraft('room', event.target.value as LaboratoryRoom)} disabled={busy} required>{LABORATORIES.map((room) => <option key={room} value={room}>{room} · Laboratory Equipment Room</option>)}</select></div>
            <div className="field-grid">
              <div className="form-field"><Label htmlFor="asset-manufacturer">Manufacturer</Label><Input id="asset-manufacturer" value={draft.manufacturer} placeholder="e.g. Rigol" onChange={(event) => updateDraft('manufacturer', event.target.value)} disabled={busy} required /></div>
              <div className="form-field"><Label htmlFor="asset-model">Model</Label><Input id="asset-model" value={draft.model} placeholder="e.g. DS1054Z" onChange={(event) => updateDraft('model', event.target.value)} disabled={busy} required /></div>
              <div className="form-field"><Label htmlFor="asset-purchased">Date purchased</Label><Input id="asset-purchased" type="date" max={today} value={draft.purchasedOn} onChange={(event) => updateDraft('purchasedOn', event.target.value)} disabled={busy} required /></div>
              <div className="form-field"><Label htmlFor="asset-calibrated">Last calibration date</Label><Input id="asset-calibrated" type="date" max={today} value={draft.lastCalibratedOn} onChange={(event) => updateDraft('lastCalibratedOn', event.target.value)} disabled={busy} required /></div>
              <div className="form-field"><Label htmlFor="asset-condition">Physical condition</Label><select id="asset-condition" className="native-select" value={draft.condition} onChange={(event) => updateDraft('condition', event.target.value as Condition)} disabled={busy}>{CONDITIONS.map((value) => <option key={value}>{value}</option>)}</select></div>
              <div className="form-field"><Label htmlFor="asset-status">Current status</Label><Input id="asset-status" value={draft.status} readOnly /><p className="field-hint">Managed through checkout, return, and calibration.</p></div>
              {draft.status === 'In Transit / Out for Calibration' && <>
                <div className="form-field"><Label htmlFor="asset-transit">Transit start date</Label><Input id="asset-transit" type="date" max={today} value={draft.transitStart ?? ''} onChange={(event) => updateDraft('transitStart', event.target.value)} disabled={busy} required /></div>
                <div className="form-field"><Label htmlFor="asset-return">Estimated return date</Label><Input id="asset-return" type="date" aria-invalid={Boolean(editTransitError)} value={draft.estimatedReturn ?? ''} onChange={(event) => updateDraft('estimatedReturn', event.target.value)} disabled={busy} required /></div>
                {editTransitError && <div className="col-span-full">{fieldError('edit-transit-error', editTransitError)}</div>}
              </>}
            </div>
            <div className="form-field"><Label htmlFor="asset-remarks">Maintenance / condition remarks</Label><Textarea id="asset-remarks" rows={3} value={draft.remarks} placeholder="Latest maintenance or condition notes…" onChange={(event) => updateDraft('remarks', event.target.value)} disabled={busy} /></div>
            {errorMessage}{footer(workflow.type === 'add' ? 'Add equipment' : 'Save changes')}
          </form>}

          {workflow.type === 'delete' && asset && <form onSubmit={(event) => { event.preventDefault(); void perform(() => service.deleteAsset(role, asset.id), `${asset.id} removed from inventory.`) }}>
            <div className="delete-warning"><AlertTriangle className="size-5 shrink-0" aria-hidden="true" /><p>Delete <strong>{asset.id}</strong> from the active inventory? Existing usage histories are retained. This action cannot be undone from the inventory.</p></div>
            {asset.status !== 'Available' && <p className="form-error">Return this unit or complete its calibration before deleting it.</p>}
            {errorMessage}<div className="form-footer"><Button type="button" variant="outline" onClick={cancel}>Cancel</Button><Button type="submit" variant="destructive" disabled={busy || asset.status !== 'Available'}>{busy && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}Delete equipment</Button></div>
          </form>}

          {workflow.type === 'details' && asset && <>
            <AssetPhoto asset={asset} className="detail-photo" />
            <dl className="detail-grid">
              <div><dt>Laboratory room</dt><dd>{asset.room} · Laboratory Equipment Room</dd></div>
              <div><dt>Manufacturer / model</dt><dd>{asset.manufacturer} · {asset.model}</dd></div>
              <div><dt>DLSU AMO serial number</dt><dd>{asset.amoNumber || 'Not recorded'}</dd></div>
              <div><dt>Product serial number</dt><dd>{asset.serial}</dd></div>
              {asset.status === 'In Use' && asset.dueAt && <div><dt>Due back</dt><dd>{formatTimestamp(asset.dueAt)}{new Date(asset.dueAt) < new Date() ? ' · Overdue' : ''}</dd></div>}
              <div><dt>Date purchased</dt><dd>{formatDate(asset.purchasedOn)}</dd></div>
              <div><dt>Last calibration</dt><dd>{formatDate(asset.lastCalibratedOn)}</dd></div>
              <div><dt>Physical condition</dt><dd>{asset.condition}</dd></div>
              <div><dt>Lifecycle status</dt><dd>{flags?.calibrationDue ? 'Calibration due' : 'Calibration current'}{flags?.replacementRecommended && ' · Replacement recommended'}</dd></div>
              {asset.transitStart && <div><dt>Transit started</dt><dd>{formatDate(asset.transitStart)}</dd></div>}
              {asset.estimatedReturn && <div><dt>Estimated return</dt><dd>{formatDate(asset.estimatedReturn)}</dd></div>}
              <div className="detail-full"><dt>Latest remarks</dt><dd>{asset.remarks || 'No remarks recorded.'}</dd></div>
            </dl>
            <section className="asset-history" aria-labelledby="history-title">
              <div className="section-heading"><h3 id="history-title">Utilization history</h3><span>{assetHistory.length} {assetHistory.length === 1 ? 'record' : 'records'}</span></div>
              {assetHistory.length === 0 ? <p className="field-hint">No utilization records for this equipment yet.</p> : <ul className="history-list">{assetHistory.map((entry) => <li key={entry.id}>
                <div className="history-heading"><strong>{entry.category}</strong><span>{entry.returnedAt ? `${entry.hours} h utilized` : 'Currently in use'}</span></div>
                <p>Checked out {formatTimestamp(entry.checkedOutAt)}</p>
                {!entry.returnedAt && entry.dueAt && <p className={isOverdue(entry) ? 'history-overdue' : undefined}>Due {formatTimestamp(entry.dueAt)}{isOverdue(entry) ? ' · Overdue' : ''}</p>}
                {entry.returnedAt && <p>Returned {formatTimestamp(entry.returnedAt)} · {awaitingInspection(entry) ? 'Awaiting technician inspection' : entry.condition}</p>}
                {entry.liability && entry.liability !== 'None' && <p className={hasOutstandingLiability(entry) ? 'history-overdue' : undefined}>{entry.liability}{entry.liabilityNotes ? `: ${entry.liabilityNotes}` : ''}</p>}
                {role === 'technician' && 'borrowerId' in entry && <p className="private-borrower">Borrower code: <strong>{entry.borrowerId}</strong></p>}
                {role === 'technician' && entry.returnedAt && onOpenWorkflow && <Button type="button" variant="outline" className="mt-1 h-7 text-xs" onClick={() => onOpenWorkflow({ type: 'inspect', asset, usage: entry })}>{awaitingInspection(entry) ? 'Inspect' : 'Update inspection'}</Button>}
              </li>)}</ul>}
            </section>
            <div className="form-footer"><Button type="button" variant="outline" onClick={onClose}>Close details</Button></div>
          </>}
        </>}
      </DialogContent>
    </Dialog>
  )
}

import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { ArrowRight, Battery, BatteryLow, Box, Check, Crosshair, Layers, MapPin, Pause, Play, Plus, Radio, Settings2, Moon, Trash2, Wifi, WifiOff, ZoomIn, ZoomOut } from 'lucide-react'

import { Button } from './ui/button'

import { Input } from './ui/input'

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog'

import type { Asset, LaboratoryRoom, Role } from '@/lib/domain'

import { service, watchPositions } from '@/lib/service'

import { batterySummary, exampleLayout, isPlottable, tagActivity, visiblePositions, separateMarkers, shelfAt, simulationFrame, validateLayout, type PositionSample, type RoomLayout, type TagBinding, type TrackingSnapshot } from '@/lib/tracking'

import './room-map.css'



/** A one-off request from the location explorer, handled with the map's own selection behavior. */
export interface LocationRequest { seq: number; room: LaboratoryRoom; kind: 'shelf' | 'asset'; id: string }
export interface MapSelection { shelfId: string | null; assetId: string | null }
interface Props { room: LaboratoryRoom; role: Role; assets: Asset[]; onInspect: (asset: Asset) => void; request?: LocationRequest | null; onSelectionChange?: (selection: MapSelection) => void; onSnapshot?: (room: LaboratoryRoom, snapshot: TrackingSnapshot | (Omit<TrackingSnapshot, 'layout'> & { layout: RoomLayout | null })) => void }

const timeText = (value?: string) => value ? new Date(value).toLocaleString('en-PH', { dateStyle: 'short', timeStyle: 'medium', hour12: false }) : 'No sample'

const errorText = (error: unknown) => error instanceof Error ? error.message : 'Unable to update tracking.'



export function RoomMap({ room, role, assets, onInspect, request, onSelectionChange, onSnapshot }: Props) {

  const [snapshot, setSnapshot] = useState<TrackingSnapshot>({ layout: exampleLayout(room), tags: [], positions: [] })

  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [connected, setConnected] = useState(false)

  const [simulation, setSimulation] = useState(false), [tick, setTick] = useState(0), [paused, setPaused] = useState(false)

  const [selectedTag, setSelectedTag] = useState<string | null>(null), [selectedShelf, setSelectedShelf] = useState<string | null>(null)

  const [shelfPopupOpen, setShelfPopupOpen] = useState(false)
  const shelfTriggerRef = useRef<HTMLElement | SVGElement | null>(null)
  const [zoom, setZoom] = useState(1), [filter, setFilter] = useState(''), [trails, setTrails] = useState<Record<string, PositionSample[]>>({})

  const [editor, setEditor] = useState(false), [binding, setBinding] = useState<TagBinding | null>(null), [notice, setNotice] = useState('')

  const [demoBindings, setDemoBindings] = useState<Record<string, TagBinding>>({})

  const [demoSource, setDemoSource] = useState({ assets, layout: snapshot.layout, startedAt: Date.now() })

  const refreshRef = useRef<() => Promise<void>>(async () => {})
  const onSnapshotRef = useRef(onSnapshot); onSnapshotRef.current = onSnapshot

  useEffect(() => {

    let active = true, busy = false

    const refresh = async () => {

      if (!active || busy) return

      busy = true

      try {

        const next = await service.tracking(room)

        if (active) { setSnapshot({ ...next, layout: next.layout ?? exampleLayout(room) }); setError(''); onSnapshotRef.current?.(room, next) }

      } catch (cause) { if (active) setError(errorText(cause)) }

      finally { busy = false; if (active) setLoading(false) }

    }

    refreshRef.current = refresh

    void refresh()

    const stop = watchPositions(room, () => { void refresh() }, value => { if (active) setConnected(value) })

    // Recovery snapshots also cover reconnects and the terminal-only student view.

    // Each request finishes before another starts, avoiding overlapping responses.

    const timer = setInterval(() => { void refresh() }, role === 'student' ? 1000 : 5000)

    return () => { active = false; clearInterval(timer); stop() }

  }, [room, role])

  useEffect(() => {

    if (!simulation || paused) return

    const timer = setInterval(() => setTick(n => n + 1), 1000)

    return () => clearInterval(timer)

  }, [simulation, paused])

  const generated = useMemo(() => simulationFrame(demoSource.assets, demoSource.layout, tick, demoSource.startedAt), [demoSource, tick])

  const view = simulation ? { ...generated, tags: generated.tags.map(t => demoBindings[t.tagId] ?? t) } : snapshot

  const { layout, tags, positions } = view

  useEffect(() => {

    setTrails(previous => {

      const next = { ...previous }

      for (const p of positions) if (isPlottable(layout, p)) {

        const trail = next[p.tagId] ?? []

        if ((trail.at(-1)?.positionObservedAt ?? trail.at(-1)?.observedAt) !== (p.positionObservedAt ?? p.observedAt)) next[p.tagId] = [...trail, p].slice(-40)

      }

      return next

    })

  }, [positions, layout])

  const [now, setNow] = useState(Date.now)
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  const activityNow = simulation ? demoSource.startedAt + tick * 1000 : now
  const points = separateMarkers(visiblePositions(positions, selectedTag, activityNow), layout)
  const sleepingCount = positions.filter(p => tagActivity(p, activityNow) === 'asleep').length

  const active = tags.find(t => t.tagId === selectedTag)

  const sample = positions.find(p => p.tagId === selectedTag)

  const equipment = assets.find(a => a.id === active?.assetId)

  const shelf = layout.shelves.find(s => s.id === selectedShelf)

  const scale = Math.min(520 / layout.width, 470 / layout.height), ox = 48, oy = 26

  const roomW = layout.width * scale, roomH = layout.height * scale

  const px = (x: number) => ox + x * scale, py = (y: number) => oy + (layout.height - y) * scale

  const shelfTags = shelf ? tags.filter(t => t.shelfId === shelf.id || shelfAt(layout, positions.find(p => p.tagId === t.tagId))?.id === shelf.id) : []

  const filtered = tags.filter(t => `${t.tagId} ${t.assetId} ${assets.find(a => a.id === t.assetId)?.name}`.toLowerCase().includes(filter.toLowerCase()))

  function chooseTag(t: TagBinding) { setSelectedTag(t.tagId); if (!shelfPopupOpen) setSelectedShelf(shelfAt(layout, positions.find(p => p.tagId === t.tagId))?.id ?? t.shelfId) }
  function openShelf(id: string, trigger?: HTMLElement | SVGElement) { shelfTriggerRef.current = trigger ?? document.activeElement as HTMLElement; setSelectedShelf(id); setShelfPopupOpen(true) }

  const handledRequest = useRef(0)
  useEffect(() => {
    if (!request || request.room !== room || loading || handledRequest.current === request.seq) return
    handledRequest.current = request.seq
    if (request.kind === 'shelf') { if (layout.shelves.some(s => s.id === request.id)) openShelf(request.id); return }
    const tag = tags.find(t => t.assetId === request.id)
    if (tag) chooseTag(tag)
    else { const asset = assets.find(a => a.id === request.id); if (asset) onInspect(asset) }
  })
  const onSelectionRef = useRef(onSelectionChange); onSelectionRef.current = onSelectionChange
  const selectedAssetId = active?.assetId ?? null
  useEffect(() => { onSelectionRef.current?.({ shelfId: selectedShelf, assetId: selectedAssetId }) }, [selectedShelf, selectedAssetId])

  function toggleSimulation() { setDemoSource({ assets, layout: snapshot.layout, startedAt: Date.now() }); setDemoBindings({}); setSimulation(!simulation); setTick(0); setPaused(false); setTrails({}); setSelectedTag(null); setSelectedShelf(null); setShelfPopupOpen(false); setNotice('') }

  async function saveBinding(value: TagBinding) {

    if (simulation) setDemoBindings(previous => ({ ...previous, [value.tagId]: value }))

    else { await service.saveTag(value); await refreshRef.current() }

    setBinding(null); setNotice(simulation ? 'Simulation assignment updated for this preview only.' : 'Tag assignment saved.')

  }

  return <section className="tracking-workspace" aria-label="Room tracking workspace">

    <div className="tracking-commandbar"><div className={`feed-state ${simulation ? 'simulation' : error ? 'warning' : ''}`}>{simulation ? <Play size={13} /> : connected ? <Wifi size={14} /> : <Radio size={14} />}<strong>{simulation ? `SIMULATION${paused ? ' · PAUSED' : ' · 1 Hz'}` : error ? 'Feed unavailable' : connected ? 'Realtime connected' : loading ? 'Connecting…' : role === 'student' ? 'Terminal updates' : 'Snapshot updates'}</strong><span>{simulation ? 'Synthetic positions · no records saved' : positions.length ? `${positions.length} last-known positions` : 'Waiting for gateway samples'}</span></div><div className="tracking-tools">{role === 'technician' && <><Button variant="outline" onClick={toggleSimulation}>{simulation ? <Pause size={13} /> : <Play size={13} />}{simulation ? 'Exit simulation' : 'Run simulation'}</Button><Button variant="outline" disabled={simulation} title={simulation ? 'Exit simulation to edit the saved room layout' : 'Edit room layout'} onClick={() => setEditor(true)}><Settings2 size={13} /> Edit layout</Button></>}</div></div>

    {error && <div className="tracking-message error" role="alert">{error}<Button variant="ghost" onClick={() => { void refreshRef.current() }}>Retry</Button></div>}

    {notice && <div className="tracking-message" role="status"><Check size={13} />{notice}</div>}

    <div className="tracking-grid">

      <div className="room-canvas-panel"><div className="panel-label"><span><MapPin size={13} /> {room} / FLOOR PLAN</span><span>{layout.example ? 'EXAMPLE LAYOUT' : 'MEASURED LAYOUT'} · {layout.width} × {layout.height} m</span></div>

        <div className="map-canvas-tools"><span>TOP VIEW <span className="map-unit">/ metres</span></span><div>{simulation && <button aria-label={paused ? 'Resume simulation' : 'Pause simulation'} onClick={() => setPaused(!paused)}>{paused ? <Play size={14} /> : <Pause size={14} />}</button>}<button aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom(z => Math.max(1, z - .25))}><ZoomOut size={16} /></button><span>{Math.round(zoom * 100)}%</span><button aria-label="Zoom in" disabled={zoom >= 2} onClick={() => setZoom(z => Math.min(2, z + .25))}><ZoomIn size={16} /></button><button aria-label="Fit room to view" onClick={() => setZoom(1)}><Crosshair size={15} /></button></div></div>

        <div className="room-canvas-scroll"><svg className="room-canvas" viewBox={`0 0 ${roomW + 96} ${roomH + 90}`} style={{ width: `${zoom * 100}%` }} aria-label={`Top-down map of ${room}, origin at bottom left`}>

          <rect x={ox} y={oy} width={roomW} height={roomH} className="room-floor" />

          {Array.from({ length: 11 }, (_, i) => <g key={i} className="map-grid"><line x1={px(layout.width * i / 10)} y1={oy} x2={px(layout.width * i / 10)} y2={oy + roomH} /><line x1={ox} y1={oy + roomH * i / 10} x2={ox + roomW} y2={oy + roomH * i / 10} /></g>)}

          {Array.from({ length: 6 }, (_, i) => <g key={i} className="map-axis"><text x={px(layout.width * i / 5)} y={oy + roomH + 22} textAnchor="middle">{+(layout.width * i / 5).toFixed(1)}</text><text x={ox - 12} y={py(layout.height * i / 5) + 4} textAnchor="end">{+(layout.height * i / 5).toFixed(1)}</text></g>)}

          <text x={ox + roomW / 2} y={oy + roomH + 49} className="map-axis-title" textAnchor="middle">X / m →</text><text x={13} y={oy + roomH / 2} className="map-axis-title" transform={`rotate(-90 13 ${oy + roomH / 2})`} textAnchor="middle">Y / m →</text>

          {layout.shelves.map(s => { const count = positions.filter(p => shelfAt(layout, p)?.id === s.id).length; return <g key={s.id} className={`map-shelf ${selectedShelf === s.id ? 'selected' : ''}`} role="button" tabIndex={0} aria-label={`Open ${s.label}, ${count} located tags`} onClick={e => openShelf(s.id, e.currentTarget)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openShelf(s.id, e.currentTarget) } }}><rect x={px(s.x)} y={py(s.y + s.depth)} width={s.width * scale} height={s.depth * scale} rx="2" /><text x={px(s.x + s.width / 2)} y={py(s.y + s.depth / 2) - 5} textAnchor="middle">{s.label}</text><text className="shelf-count" x={px(s.x + s.width / 2)} y={py(s.y + s.depth / 2) + 12} textAnchor="middle">{count} tag{count === 1 ? '' : 's'}</text></g> })}

          {selectedTag && <polyline className="movement-trail" points={(trails[selectedTag] ?? []).map(p => `${px(p.x!)},${py(p.y!)}`).join(' ')} />}

          {points.map(({ sample: p, dx, dy }) => { const x = Math.max(ox + 14, Math.min(ox + roomW - 14, px(p.x! + dx))), y = Math.max(oy + 14, Math.min(oy + roomH - 14, py(p.y! + dy))); const tag = tags.find(t => t.tagId === p.tagId); return <g key={p.tagId} className={`map-tag ${p.quality} activity-${tagActivity(p, activityNow)} ${selectedTag === p.tagId ? 'selected' : ''}`} role="button" tabIndex={0} aria-label={`Locate ${p.tagId}, ${tagActivity(p, activityNow)}, ${tag?.assetId}, x ${p.x?.toFixed(2)}, y ${p.y?.toFixed(2)} metres`} onClick={() => tag && chooseTag(tag)} onKeyDown={e => { if (tag && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); chooseTag(tag) } }}><line x1={px(p.x!)} y1={py(p.y!)} x2={x} y2={y} className="marker-leader" /><circle className="true-position" cx={px(p.x!)} cy={py(p.y!)} r="2" /><circle className="tag-target" cx={x} cy={y} r="16" /><circle className="tag-dot" cx={x} cy={y} r={selectedTag === p.tagId ? 8 : 6} /><text x={x + 13} y={y - 10}>{p.tagId}</text></g> })}

          {!points.length && <text x={ox + roomW / 2} y={oy + roomH / 2} className="map-empty" textAnchor="middle">{loading ? 'Loading tracking records…' : sleepingCount ? 'Stored tags are asleep · select equipment to locate' : 'No valid position samples yet'}</text>}

        </svg></div>

        <div className="map-legend"><span><i className="good" /> Good fix</span><span><i className="degraded" /> Degraded fix</span><span><Moon size={12} /> {sleepingCount} asleep · hidden until selected</span><span><Layers size={12} /> Click a shelf to open its contents</span></div><p className="map-footnote">{layout.example ? 'Illustrative room and shelf geometry; not a surveyed floor plan. ' : ''}Origin: bottom left. Sleeping tags retain their last position and shelf contents. Select one in the list to highlight it. Silence alone is not treated as sleep. Separated markers use leader lines to their unchanged coordinates.</p>

      </div>

      <aside className="tracking-inspector"><div className="panel-label"><span><Radio size={13} /> TRACKED TAGS</span><span>{tags.length}</span></div><Input aria-label="Search tracked tags" placeholder="Search tag or equipment…" value={filter} onChange={e => setFilter(e.target.value)} />

        <div className="tag-list">{filtered.map(t => { const p = positions.find(p => p.tagId === t.tagId), a = assets.find(a => a.id === t.assetId), locatedShelf = shelfAt(layout, p); return <button key={t.tagId} className={`tag-list-row ${t.tagId === selectedTag ? 'selected' : ''}`} onClick={() => chooseTag(t)}><span className={`quality-dot ${tagActivity(p, activityNow) === 'asleep' ? 'asleep' : p?.quality ?? 'unknown'}`} aria-hidden="true" /><span><strong>{a?.name ?? t.assetId}</strong><span className="mono">{t.tagId} · {t.assetId}</span><span className={`tag-activity activity-${tagActivity(p, activityNow)}`}>{tagActivity(p, activityNow) === 'asleep' ? <Moon size={11} /> : <Radio size={11} />}{tagActivity(p, activityNow) === 'unknown' ? 'Activity unknown' : tagActivity(p, activityNow) === 'asleep' ? 'Asleep · last known position' : 'Awake · motion window'}</span><span className={`tag-battery ${p?.battery?.lowBattery || p?.battery?.alarm ? 'battery-warning' : ''}`}>{p?.battery?.lowBattery ? <BatteryLow size={12} /> : <Battery size={12} />}{batterySummary(p?.battery)}</span><span>{locatedShelf ? `${locatedShelf.label} · estimated` : p && isPlottable(layout, p) ? 'Room floor' : p?.quality === 'invalid' ? 'Invalid fix' : p ? 'Outside room bounds' : 'Awaiting first sample'}</span></span><ArrowRight size={12} /></button> })}{!filtered.length && <p className="inspector-empty">{tags.length ? 'No matching tags.' : 'No real tags registered. Technicians can link equipment below or run the simulation.'}</p>}</div>

        {role === 'technician' && !simulation && <Button variant="outline" onClick={() => setBinding({ tagId: '', assetId: assets.find(a => !tags.some(t => t.assetId === a.id))?.id ?? '', room, shelfId: null, level: null, slot: null })}><Plus size={13} /> Register tag</Button>}

        <div className="panel-label inspector-section"><span>SELECTION</span><span>{active?.tagId ?? 'NONE'}</span></div>

        {active ? <div className="tag-details"><strong>{equipment?.name ?? active.assetId}</strong><dl><dt>Tag / asset</dt><dd>{active.tagId}<br />{active.assetId}</dd><dt>Coordinates</dt><dd>{sample?.x != null && sample.y != null ? `${sample.x.toFixed(3)}, ${sample.y.toFixed(3)} m` : 'No valid fix'}</dd><dt>Quality / anchors</dt><dd>{sample ? `${sample.quality} / ${sample.anchorCount}` : 'No sample'}</dd><dt>Position time</dt><dd>{timeText(sample?.positionObservedAt === undefined ? sample?.observedAt : sample.positionObservedAt ?? undefined)}</dd><dt>Activity</dt><dd>{tagActivity(sample, activityNow)}<br />{timeText(sample?.activityObservedAt ?? undefined)}</dd><dt>Received</dt><dd>{timeText(sample?.receivedAt)}</dd><dt>Assigned storage</dt><dd>{active.shelfId ? `${active.shelfId} / L${active.level} / slot ${active.slot}` : 'Unassigned'}</dd></dl><BatteryDetails sample={sample} /><p className="map-footnote">Activity is last reported by the gateway. Missing data is unknown, not asleep. Battery values are last reported measurements, not remaining lifetime estimates.</p><Button variant="outline" onClick={() => setSelectedTag(null)}>Clear selection</Button>{shelf && <Button variant="outline" onClick={e => openShelf(shelf.id, e.currentTarget)}><Layers size={13} /> Open shelf view</Button>}{equipment && <Button variant="outline" onClick={() => onInspect(equipment)}><Box size={13} /> Equipment details</Button>}{role === 'technician' && <Button variant="outline" onClick={() => setBinding(active)}><Layers size={13} /> Assign storage slot</Button>}</div> : <p className="inspector-empty">Select a tag on the map or in the list to inspect its position and equipment.</p>}

      </aside>

    </div>

    <Dialog open={shelfPopupOpen && !!shelf} onOpenChange={setShelfPopupOpen}><DialogContent className="shelf-popup sm:max-w-[1000px]" onCloseAutoFocus={event => { event.preventDefault(); if (!document.querySelector('[role="dialog"][data-state="open"]') && shelfTriggerRef.current?.isConnected) shelfTriggerRef.current.focus() }}><DialogHeader><DialogTitle>{shelf?.label} · Exploded view</DialogTitle><DialogDescription>{room} · Laboratory Equipment Room · {shelf?.levels} levels · {shelf?.slots} slots per level</DialogDescription></DialogHeader><div className="shelf-popup-content"><section className="shelf-explorer" aria-label="Shelf contents">
      {shelf ? <><p className="shelf-note">Levels and slots are technician assignments, not height measurements. Each tag has its own card, including tags sharing one slot.</p><div className="shelf-levels">{Array.from({ length: shelf.levels }, (_, index) => shelf.levels - index).map(level => <div className="shelf-level" key={level}><div className="shelf-level-label">L{level}<span>Level {level}</span></div><div className="shelf-slots">{Array.from({ length: shelf.slots }, (_, index) => index + 1).map(slot => { const occupants = shelfTags.filter(t => t.shelfId === shelf.id && t.level === level && t.slot === slot); return <div className="shelf-slot" key={slot}><span className="slot-label">SLOT {slot} <span>{occupants.length} tags</span></span>{occupants.map(t => { const p = positions.find(p => p.tagId === t.tagId), located = shelfAt(layout, p)?.id === shelf.id; return <button key={t.tagId} className={`shelf-equipment ${selectedTag === t.tagId ? 'selected' : ''}`} onClick={() => chooseTag(t)}><Box size={14} /><span><strong>{assets.find(a => a.id === t.assetId)?.name ?? t.assetId}</strong><span className="mono">{t.tagId} · {t.assetId}</span><small>{tagActivity(p, activityNow) === 'asleep' ? 'Asleep · last known shelf' : located ? 'Located in shelf footprint' : p ? 'Assigned here · position differs' : 'Assigned here · no position'}</small></span></button> })}{!occupants.length && <span className="slot-empty">No assigned equipment</span>}</div> })}</div></div> )}</div>{shelfTags.some(t => t.shelfId !== shelf.id) && <div className="unassigned-tags"><strong>Located here · level unassigned or assigned elsewhere</strong>{shelfTags.filter(t => t.shelfId !== shelf.id).map(t => <button key={t.tagId} onClick={() => chooseTag(t)}>{t.tagId} / {t.assetId}</button>)}</div>}</> : <div className="shelf-empty"><Layers size={25} /><p>Open a shelf to see its individual levels, storage slots, equipment and tags.</p></div>}

    </section></div><div className="shelf-popup-footer"><span>{shelfTags.length} tags assigned or located here</span>{equipment && active && shelfTags.some(t => t.tagId === active.tagId) && <Button variant="outline" onClick={() => { setShelfPopupOpen(false); onInspect(equipment) }}><Box size={13} /> View selected equipment</Button>}<Button variant="outline" onClick={() => setShelfPopupOpen(false)}>Close shelf view</Button></div></DialogContent></Dialog>

    <LayoutEditor open={editor} layout={snapshot.layout} onClose={() => setEditor(false)} onSave={async next => { await service.saveLayout(room, next); await refreshRef.current(); setEditor(false); setNotice('Room layout saved.'); setSelectedShelf(null) }} />

    <BindingEditor binding={binding} assets={assets} layout={layout} simulation={simulation} onClose={() => setBinding(null)} onSave={saveBinding} />

  </section>

}




function BatteryDetails({ sample }: { sample?: PositionSample }) {
  const b = sample?.battery
  return <section className={`battery-details ${b?.lowBattery || b?.alarm ? 'battery-warning' : ''}`} aria-label="Tag battery telemetry">
    <strong><Battery size={14} /> Tag battery</strong>
    {b ? <><p>{batterySummary(b)}</p><dl>
      <dt>Low battery flag</dt><dd>{b.lowBattery == null ? 'Not reported' : b.lowBattery ? 'Yes' : 'No'}</dd>
      <dt>NBM alarm</dt><dd>{b.alarm == null ? 'Not reported' : b.alarm ? 'Active' : 'Clear'}</dd>
      <dt>Fuel-gauge cycles</dt><dd>{b.chargeCycles?.toLocaleString('en-PH') ?? 'Not reported'}</dd>
      <dt>Battery word</dt><dd>{b.rawWord == null ? 'Not reported' : `0x${b.rawWord.toString(16).padStart(8, '0').toUpperCase()}`}</dd>
      <dt>Last reading</dt><dd>{timeText(sample?.batteryObservedAt ?? undefined)}</dd>
    </dl></> : <p>No battery telemetry received.</p>}
  </section>
}

function LayoutEditor({ open, layout, onClose, onSave }: { open: boolean; layout: RoomLayout; onClose: () => void; onSave: (value: RoomLayout) => Promise<void> }) {

  const [draft, setDraft] = useState(layout), [error, setError] = useState(''), [saving, setSaving] = useState(false)

  const wasOpen = useRef(false)

  useEffect(() => { if (open && !wasOpen.current) { setDraft(structuredClone(layout)); setError('') } wasOpen.current = open }, [open, layout])

  const numberField = (label: string, value: number, onChange: (n: number) => void) => <label key={label}>{label}<Input aria-label={label} type="number" min="0" max="100" step="0.05" value={value} onChange={e => onChange(Number(e.target.value))} required /></label>

  return <Dialog open={open} onOpenChange={value => { if (!value && !saving) onClose() }}><DialogContent className="layout-editor sm:max-w-[760px]"><DialogHeader><DialogTitle>Edit {layout.room} layout</DialogTitle><DialogDescription>Dimensions in metres. The origin is the room’s bottom-left corner; shelf x/y marks its bottom-left corner.</DialogDescription></DialogHeader><form onSubmit={async e => { e.preventDefault(); setError(''); setSaving(true); try { await onSave(validateLayout(draft, layout.room)) } catch (cause) { setError(errorText(cause)) } finally { setSaving(false) } }}><div className="layout-dimensions">{numberField('Room width', draft.width, width => setDraft({ ...draft, width }))}{numberField('Room height', draft.height, height => setDraft({ ...draft, height }))}<label className="layout-example"><input type="checkbox" checked={draft.example} onChange={e => setDraft({ ...draft, example: e.target.checked })} /> Example layout (not surveyed)</label></div><div className="shelf-editor-list">{draft.shelves.map((s, i) => { const update = (key: string, value: string | number) => setDraft({ ...draft, shelves: draft.shelves.map((item, j) => i === j ? { ...item, [key]: value } : item) }); return <fieldset key={i}><legend>{s.id}</legend><div className="shelf-edit-fields"><label>Shelf ID<Input aria-label={`Shelf ${i + 1} ID`} value={s.id} onChange={e => update('id', e.target.value)} required /></label><label>Label<Input aria-label={`Shelf ${i + 1} label`} value={s.label} onChange={e => update('label', e.target.value)} required /></label>{(['x', 'y', 'width', 'depth', 'levels', 'slots'] as const).map(key => numberField(`${s.id} ${key}`, s[key], value => update(key, value)))}<Button type="button" variant="ghost" aria-label={`Remove ${s.label}`} onClick={() => setDraft({ ...draft, shelves: draft.shelves.filter((_, j) => i !== j) })}><Trash2 size={14} /></Button></div></fieldset> })}</div><Button type="button" variant="outline" disabled={draft.shelves.length >= 50} onClick={() => { let n = 1; while (draft.shelves.some(s => s.id === `S-${n}`)) n++; setDraft({ ...draft, shelves: [...draft.shelves, { id: `S-${n}`, label: `Shelf ${n}`, x: 0, y: 0, width: .5, depth: .5, levels: 3, slots: 3 }] }) }}><Plus size={13} /> Add shelf</Button>{error && <p className="form-error" role="alert">{error}</p>}<div className="form-footer"><Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save room layout'}</Button></div></form></DialogContent></Dialog>

}



function BindingEditor({ binding, assets, layout, simulation, onClose, onSave }: { binding: TagBinding | null; assets: Asset[]; layout: RoomLayout; simulation: boolean; onClose: () => void; onSave: (value: TagBinding) => Promise<void> }) {

  const [draft, setDraft] = useState<TagBinding | null>(null), [error, setError] = useState(''), [saving, setSaving] = useState(false)

  const id = useId()

  useEffect(() => { setDraft(binding ? { ...binding } : null); setError('') }, [binding])

  const shelf = layout.shelves.find(s => s.id === draft?.shelfId)

  return <Dialog open={binding !== null} onOpenChange={value => { if (!value && !saving) onClose() }}><DialogContent><DialogHeader><DialogTitle>{binding?.tagId ? 'Assign storage slot' : 'Register equipment tag'}</DialogTitle><DialogDescription>{simulation ? 'Changes apply to this simulation only.' : 'Tag IDs must match the gateway output.'} Shelf levels are assigned manually because this system measures x/y only.</DialogDescription></DialogHeader>{draft && <form onSubmit={async e => { e.preventDefault(); setSaving(true); setError(''); try { await onSave(draft) } catch (cause) { setError(errorText(cause)) } finally { setSaving(false) } }}><div className="form-field"><label htmlFor={`${id}-tag`}>Tag ID</label><Input id={`${id}-tag`} value={draft.tagId} disabled={!!binding?.tagId} required pattern="[A-Za-z0-9_.:\-]{1,64}" onChange={e => setDraft({ ...draft, tagId: e.target.value })} placeholder="e.g. 0x0101" /></div><div className="form-field"><label htmlFor={`${id}-asset`}>Equipment</label><select id={`${id}-asset`} className="native-select" value={draft.assetId} disabled={!!binding?.tagId} required onChange={e => setDraft({ ...draft, assetId: e.target.value })}><option value="">Select equipment</option>{assets.map(a => <option key={a.id} value={a.id}>{a.id} · {a.name}</option>)}</select></div><div className="form-field"><label htmlFor={`${id}-shelf`}>Assigned shelf</label><select id={`${id}-shelf`} className="native-select" value={draft.shelfId ?? ''} onChange={e => setDraft({ ...draft, shelfId: e.target.value || null, level: e.target.value ? 1 : null, slot: e.target.value ? 1 : null })}><option value="">Unassigned</option>{layout.shelves.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select></div>{shelf && <div className="field-grid">{(['level', 'slot'] as const).map(key => <div className="form-field" key={key}><label htmlFor={`${id}-${key}`}>{key === 'level' ? 'Shelf level' : 'Storage slot'}</label><select id={`${id}-${key}`} className="native-select" value={draft[key] ?? 1} onChange={e => setDraft({ ...draft, [key]: Number(e.target.value) })}>{Array.from({ length: key === 'level' ? shelf.levels : shelf.slots }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></div>)}</div>}{error && <p className="form-error" role="alert">{error}</p>}<div className="form-footer"><Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save assignment'}</Button></div></form>}</DialogContent></Dialog>

}


import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { Box, ChevronRight, DoorOpen, Layers, PackageOpen } from 'lucide-react'
import type { Asset, LaboratoryRoom } from '@/lib/domain'
import { exampleLayout, type RoomLayout, type Shelf, type TagBinding } from '@/lib/tracking'
import './location-tree.css'

/** The parts of a room's tracking snapshot the tree reads. Positions are not needed. */
export interface RoomLocations { layout: RoomLayout | null; tags: TagBinding[]; unavailable?: boolean }
export type TreeSelection = { kind: 'room'; room: LaboratoryRoom } | { kind: 'shelf'; room: LaboratoryRoom; shelfId: string } | { kind: 'asset'; room: LaboratoryRoom; assetId: string }

interface Props {
  rooms: readonly LaboratoryRoom[]
  assets: Asset[]
  locations: Partial<Record<LaboratoryRoom, RoomLocations>>
  selection: TreeSelection
  onSelectRoom: (room: LaboratoryRoom) => void
  onSelectShelf: (room: LaboratoryRoom, shelf: Shelf) => void
  onSelectAsset: (room: LaboratoryRoom, asset: Asset) => void
}

type Row = { key: string; level: number; parent?: string; kind: 'room' | 'shelf' | 'unassigned' | 'equipment'; label: string; meta?: string; count?: number; branch: boolean; room: LaboratoryRoom; shelf?: Shelf; asset?: Asset; status?: Asset['status'] }

const statusClass: Record<Asset['status'], string> = { Available: 'available', 'In Use': 'in-use', 'In Transit / Out for Calibration': 'transit' }
const statusShort: Record<Asset['status'], string> = { Available: 'Available', 'In Use': 'In use', 'In Transit / Out for Calibration': 'Out for calibration' }

/** Builds Room → Shelf → Equipment from saved layouts and technician shelf assignments. */
function buildTree(rooms: readonly LaboratoryRoom[], assets: Asset[], locations: Props['locations']) {
  return rooms.map(room => {
    const data = locations[room]
    const layout = data?.layout ?? exampleLayout(room)
    const roomAssets = assets.filter(a => a.room === room)
    const byId = new Map(roomAssets.map(a => [a.id, a]))
    const tags = (data?.tags ?? []).filter(t => t.room === room && byId.has(t.assetId))
    const shelves = layout.shelves.map(shelf => ({
      shelf,
      items: tags.filter(t => t.shelfId === shelf.id).sort((a, b) => (b.level ?? 0) - (a.level ?? 0) || (a.slot ?? 0) - (b.slot ?? 0)).map(t => ({ asset: byId.get(t.assetId)!, tag: t })),
    }))
    const placed = new Set(shelves.flatMap(s => s.items.map(i => i.asset.id)))
    const unassigned = roomAssets.filter(a => !placed.has(a.id))
    return { room, loaded: !!data, unavailable: !!data?.unavailable, example: layout.example, shelves, unassigned, total: roomAssets.length }
  })
}

export function LocationTree({ rooms, assets, locations, selection, onSelectRoom, onSelectShelf, onSelectAsset }: Props) {
  const tree = useMemo(() => buildTree(rooms, assets, locations), [rooms, assets, locations])
  // Rooms start closed and open only when clicked; the selection stays highlighted on its nearest visible row.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [focusKey, setFocusKey] = useState<string>(`room:${selection.room}`)
  const listRef = useRef<HTMLUListElement>(null)

  const selectedKey = selection.kind === 'room' ? `room:${selection.room}` : selection.kind === 'shelf' ? `shelf:${selection.room}:${selection.shelfId}` : `asset:${selection.room}:${selection.assetId}`

  // The selected entry's ancestors, used to highlight the nearest visible row while its branch is closed.
  const ancestors = useMemo(() => {
    const keys = [`room:${selection.room}`]
    if (selection.kind === 'shelf') keys.push(`shelf:${selection.room}:${selection.shelfId}`)
    if (selection.kind === 'asset') {
      const shelf = tree.find(r => r.room === selection.room)?.shelves.find(s => s.items.some(i => i.asset.id === selection.assetId))
      keys.push(shelf ? `shelf:${selection.room}:${shelf.shelf.id}` : `unassigned:${selection.room}`)
    }
    return keys.join('|')
  }, [selection, tree])
  useEffect(() => { setFocusKey(selectedKey) }, [selectedKey])

  const rows = useMemo(() => {
    const out: Row[] = []
    for (const r of tree) {
      const roomKey = `room:${r.room}`
      out.push({ key: roomKey, level: 1, kind: 'room', label: r.room, meta: 'Laboratory Equipment Room', count: r.total, branch: true, room: r.room })
      if (!expanded.has(roomKey)) continue
      for (const { shelf, items } of r.shelves) {
        const shelfKey = `shelf:${r.room}:${shelf.id}`
        out.push({ key: shelfKey, parent: roomKey, level: 2, kind: 'shelf', label: shelf.label, meta: `${shelf.levels} levels · ${shelf.slots} slots`, count: items.length, branch: true, room: r.room, shelf })
        if (expanded.has(shelfKey)) for (const { asset, tag } of items) out.push({ key: `asset:${r.room}:${asset.id}`, parent: shelfKey, level: 3, kind: 'equipment', label: asset.name, meta: `${asset.id} · L${tag.level ?? '–'} · Slot ${tag.slot ?? '–'}`, branch: false, room: r.room, asset, status: asset.status })
      }
      if (r.unassigned.length) {
        const key = `unassigned:${r.room}`
        out.push({ key, parent: roomKey, level: 2, kind: 'unassigned', label: 'No shelf assigned', meta: 'Equipment without a shelf slot', count: r.unassigned.length, branch: true, room: r.room })
        if (expanded.has(key)) for (const asset of r.unassigned) out.push({ key: `asset:${r.room}:${asset.id}`, parent: key, level: 3, kind: 'equipment', label: asset.name, meta: asset.id, branch: false, room: r.room, asset, status: asset.status })
      }
    }
    return out
  }, [tree, expanded])

  const highlightKey = rows.some(r => r.key === selectedKey) ? selectedKey : ancestors.split('|').reverse().find(key => rows.some(r => r.key === key))

  // Keep a focusable row even when the focused one collapses out of view.
  const tabKey = rows.some(r => r.key === focusKey) ? focusKey : highlightKey ?? rows[0]?.key

  function toggle(key: string, open?: boolean) {
    setExpanded(prev => { const next = new Set(prev); if (open ?? !next.has(key)) next.add(key); else next.delete(key); return next })
  }
  function activate(row: Row) {
    setFocusKey(row.key)
    if (row.kind === 'room') { toggle(row.key); onSelectRoom(row.room) }
    else if (row.kind === 'shelf' && row.shelf) { toggle(row.key, true); onSelectShelf(row.room, row.shelf) }
    else if (row.kind === 'unassigned') toggle(row.key)
    else if (row.asset) onSelectAsset(row.room, row.asset)
  }
  function focusRow(key: string | undefined) {
    if (!key) return
    setFocusKey(key)
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus())
  }
  function onKeyDown(event: KeyboardEvent, row: Row) {
    const index = rows.findIndex(r => r.key === row.key)
    const keys: Record<string, () => void> = {
      ArrowDown: () => focusRow(rows[index + 1]?.key),
      ArrowUp: () => focusRow(rows[index - 1]?.key),
      Home: () => focusRow(rows[0]?.key),
      End: () => focusRow(rows.at(-1)?.key),
      ArrowRight: () => { if (!row.branch) return; if (!expanded.has(row.key)) toggle(row.key, true); else focusRow(rows[index + 1]?.parent === row.key ? rows[index + 1].key : undefined) },
      ArrowLeft: () => { if (row.branch && expanded.has(row.key)) toggle(row.key, false); else focusRow(row.parent) },
      Enter: () => activate(row),
      ' ': () => activate(row),
    }
    const action = keys[event.key]
    if (action) { event.preventDefault(); action() }
  }

  return <ul ref={listRef} className="location-tree" role="tree" aria-label="Rooms, shelves and equipment">
    {rows.map(row => {
      const open = row.branch && expanded.has(row.key)
      const selected = row.key === selectedKey
      const containsSelection = !selected && row.key === highlightKey
      const Icon = row.kind === 'room' ? DoorOpen : row.kind === 'shelf' ? Layers : row.kind === 'unassigned' ? PackageOpen : Box
      return <li key={row.key} className={`loc-node ${selected ? 'selected' : ''} ${containsSelection ? 'contains-selection' : ''}`} data-kind={row.kind === 'equipment' ? 'equipment' : row.kind} role="none">
        <div
          className="loc-row" role="treeitem" data-key={row.key} aria-level={row.level} aria-expanded={row.branch ? open : undefined} aria-selected={selected}
          tabIndex={row.key === tabKey ? 0 : -1} style={{ '--loc-level': row.level } as CSSProperties}
          title={row.meta ? `${row.label} · ${row.meta}` : row.label}
          onClick={() => activate(row)} onKeyDown={e => onKeyDown(e, row)} onFocus={() => setFocusKey(row.key)}
        >
          {row.branch
            ? <span className="loc-disclosure" aria-hidden="true" onClick={e => { e.stopPropagation(); setFocusKey(row.key); toggle(row.key) }}><ChevronRight size={14} strokeWidth={2} /></span>
            : <span className="loc-disclosure-spacer" aria-hidden="true" />}
          <Icon className="loc-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="loc-text">
            <span className="loc-label">{row.label}</span>
            {row.meta && <span className="loc-meta">{row.meta}</span>}
          </span>
          {row.status && <span className={`loc-status ${statusClass[row.status]}`} title={row.status}><span className="sr-only">{statusShort[row.status]}</span></span>}
          {row.count !== undefined && <span className="loc-count" aria-label={`${row.count} equipment`}>{row.count}</span>}
        </div>
      </li>
    })}
    {tree.some(r => !r.loaded) && <li className="loc-note" role="none">Loading saved shelf layouts…</li>}
    {tree.filter(r => r.unavailable).map(r => <li key={r.room} className="loc-note warning" role="none">{r.room} shelf assignments are unavailable. Showing the example layout.</li>)}
    {tree.some(r => r.loaded && r.example) && <li className="loc-note" role="none">Shelves follow the saved room layout. Example layouts are not surveyed plans.</li>}
  </ul>
}

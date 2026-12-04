# Room tracking: software integration

## Current scope and limits

The website presents gateway-computed x/y positions. It does not compute TDoA,
multilateration, confidence weights or EKF estimates. No firmware, MQTT broker or
gateway is provisioned by this change. The browser's **Run simulation** control
is technician-only, explicitly labeled, and never writes samples, tag bindings,
movement events or usage records. Simulation stops when leaving the view.

Both rooms start with **example** 5 × 5 m layouts. These are illustrative, not
surveyed room measurements or a claim that the whole room is the thesis test
volume. Technicians can edit room dimensions and shelf footprints, levels and
slots. Keep the example checkbox checked until actual geometry is entered.
Coordinates use metres, bottom-left origin, x right, y up. The gateway must use
the same room coordinate frame. It must convert another frame before publishing.

Shelf footprint detection is horizontal containment, not a precision guarantee.
Degraded samples stay visibly degraded. Invalid fixes and out-of-room samples
are listed without a map marker; they are not snapped into the room. A quiet tag
may be asleep, so the UI reports last-known positions rather than claiming that
every stationary tag is offline. A shelf level/slot is manually assigned storage,
not a height measurement. Multiple tags may share a slot. Leader lines separate
overlapping markers visually without changing stored coordinates.

## Existing path and prepared receiving interface

Gateway → MQTT over TLS → separately hosted bridge → HTTPS ingestion → Supabase
PostgreSQL → Supabase Realtime → technician dashboard.

The bridge can send to `POST /api/tracking/ingest`. This request-scoped endpoint
does not host MQTT or hold a socket open. Alternatively, the bridge may call the
public Supabase `lms_tracking` RPC with `p_action: "ingest"`, the packet as
`p_payload`, and its scoped credential as `p_gateway_token`. The database applies
the same authorization, room binding and deduplication in both paths.

No real gateway credential is created automatically. When the gateway is ready:

1. Sign in as technician and save the measured room layout.
2. In **Room tracking**, register a real tag ID against an equipment asset. Assign
   a shelf level/slot if appropriate. `SIM-` IDs are reserved and cannot be saved.
3. A signed-in technician can `POST /api/tracking/gateway` with
   `{"room":"V313","gatewayId":"pi-v313"}`. Like other technician mutations,
   this requires the terminal cookie, technician Bearer JWT and matching Origin.
   The response contains a 64-character random `token`, returned once. Provision
   it on the bridge through an environment secret. Issuing again rotates the
   credential and invalidates the former value. Never use the technician password
   as a gateway key, store a gateway key in Vite, or commit it to source.
4. Send JSON with `Authorization: Bearer <gateway token>` over HTTPS. This machine
   endpoint does not use the technician browser cookie or browser Origin. It
   offers no cross-origin browser access. Only that gateway's room is accepted.
5. Preserve event IDs and original observed timestamps during queued retries.
   Confirm database acknowledgement before removing a record from the gateway
   or bridge's persistent queue. The provided Python sink is a transport adapter;
   the gateway/bridge retains responsibility for durable queuing and MQTT ACKs.

## Proposed version 1 cloud packet

The chapters specify semantic fields, but not an exact serialized cloud schema.
This is the application's proposed wire contract; adapt the bridge when the real
gateway JSON is finalized. Raw v3 anchor records are **not** this cloud packet.
The asset identifier is resolved from the registered tag-to-asset mapping; radio
and position samples never include borrower codes, student IDs or borrower names.

```json
{
  "version": 1,
  "eventId": "901382d6-2994-496e-92ef-d30e13e8b40f",
  "gatewayId": "pi-v313",
  "tagId": "0x0101",
  "room": "V313",
  "x": 1.275,
  "y": 4.175,
  "observedAt": "2026-10-21T08:00:00.000Z",
  "quality": "good",
  "anchorCount": 4,
  "estimatorState": "ekf_tracking",
  "activityState": "awake",
  "battery": {
    "voltageMv": 2980,
    "lowBattery": false,
    "alarm": false,
    "chargeCycles": 15300
  }
}
```

- `eventId`: unique UUID for one immutable sample. Retrying the identical event
  returns `accepted: true, duplicate: true`. Reusing it with different data fails.
- `observedAt`: absolute ISO 8601 timestamp with timezone from synchronized
  gateway system time, not raw radio ticks. Server receipt time is separate.
- `quality`: `good`, `degraded`, or `invalid`. Map the gateway's quality/geometry/
  NLOS indicator into these categories; retain its state in `estimatorState`.
  Invalid fixes require both `x` and `y` to be `null`.
- `anchorCount`: integer 0–32. The gateway decides whether the fix is valid.
- All accepted samples are retained. Late samples do not overwrite newer
  last-known positions. Future timestamps beyond five minutes are rejected.
  A gateway-specific row lock and tag row lock serialize concurrent ingestion.
- Shelf-boundary transitions are recorded only between two valid, chronological
  samples. These are geometric zone estimates; noise near boundaries may produce
  repeated transitions. No unvalidated hysteresis or dwell threshold is assumed.

## Wake-on-motion and battery extension (version 1, additive)

`kind` defaults to `position`, so earlier gateway packets remain accepted. Optional
`activityState` is `awake`, `asleep`, or `unknown`. The gateway/bridge must report
the actual firmware activity transition; **missing packets alone never prove
sleep**. When that signal is not available, leave the state unknown. Report awake
on motion-triggered blinks and send an explicit sleep transition after the active
window. The chapter's five-second window restarts on motion; this website does
not run the firmware timer or infer sleep from network silence. An awake report
older than 15 seconds is displayed as activity unknown (a UI freshness rule,
not the firmware sleep threshold). Last reported asleep remains labeled asleep.

Sleeping dots are hidden, while last-known coordinates, shelf counts, assignments
and equipment cards are retained. Selecting a sleeping tag in the right list or
shelf popup reveals just that tag's marker; clearing selection hides it again.
Unknown activity stays visible and is never presented as confirmed sleep.

Use a telemetry-only event for sleep or battery updates without a new location:

```json
{
  "version": 1,
  "kind": "telemetry",
  "eventId": "0c218985-508d-4786-a89a-7c1a78b71821",
  "gatewayId": "pi-v313",
  "tagId": "0x0101",
  "room": "V313",
  "observedAt": "2026-10-21T08:00:05.000Z",
  "activityState": "asleep"
}
```

Telemetry needs at least activity or battery data. Coordinates on telemetry
events are discarded; location quality and its measurement timestamp are
preserved from the last position event. Position, activity and battery are ordered
independently by observation time / event ID, so delayed battery updates cannot
move a tag or erase a newer sleep state. Missing battery fields at the event level
preserve the last battery reading. Each supplied battery object replaces the
previous reading as a whole; omit unavailable fields rather than claiming they
were measured again. Retries must retain all telemetry fields unchanged.

The chapter specifies nRF52833 SAADC cell voltage, NBM alarm/low-battery flags,
a fuel-gauge DC-DC cycle counter and a packed 32-bit battery word. The cloud
`battery` object accepts these optional fields (at least one):

| Field | Value / unit |
| --- | --- |
| `voltageMv` | Integer cell voltage in millivolts, 0–5000 |
| `lowBattery` | Boolean decoded low-battery flag |
| `alarm` | Boolean decoded NBM alarm flag |
| `chargeCycles` | Unsigned 32-bit fuel-gauge DC-DC cycle count; not battery recharge cycles |
| `rawWord` | Unsigned 32-bit original packed battery-status word |

The exact firmware bit offsets/scaling are not defined in the attached chapters.
The bridge supplies decoded values when that format is confirmed; the receiver
can retain `rawWord` without guessing its layout. The UI displays voltage,
flags, counter, raw word and reading time, or “Battery not reported.” It does not
convert voltage/cycle count into percentage or remaining days. The thesis's
365-day design target is not a measured remaining-life estimate.

Simulation includes one motion-active tag, sleeping shelf tags and a synthetic
low-battery example. Its timestamps freeze when paused and sleeping positions
remain unchanged. It never calls ingestion or writes telemetry to Supabase.

## Live feed and access

Technician and authenticated auditor previews subscribe to `lms_position_latest`
through Supabase Postgres Changes using the existing memory-only Auth session.
RLS validates the live technician session. The subscription only carries
equipment/spatial data. A five-second capability-checked snapshot recovers missed
events, layout changes and tag registrations. Student terminals keep their
existing no-account design and read capability-checked snapshots every second;
they do not receive anonymous direct-table grants or persistent JWTs.

Do not claim the thesis ≤2 s end-to-end target has been demonstrated by this
simulation. It requires measurements with the real gateway, broker and network.
The current sample trail retains 40 positions in the active browser view; the
database retains the accepted history. It is not a historical playback tool.

## Database and rollback

Applied migrations: `20261021082447_room_tracking.sql` and the additive
`tag_activity_battery` migration. Existing inventory,
photographs, borrowing and report schemas are preserved. The new RLS tables
without read policies are intentionally denied by default: snapshots and writes
go through the authorization-checking `lms_tracking` RPC. Only the latest table
has a technician SELECT grant for Realtime. No service-role key is deployed.

Revert application behavior by restoring the preceding Vercel deployment.
Retain the additive tables and history. Correct database changes forward rather
than dropping tracking data. The existing warning about the deliberately weak
temporary technician password remains; it is unrelated to gateway authorization.

Verification: `src/lib/tracking.test.ts`, `supabase/tests/tracking.sql`, `supabase/tests/tag-telemetry.sql`, existing
automated/integration suites, and browser review of simulation, selection, shared
slots, layout editing, room switching and read-only student controls. SQL fixtures
are rolled back; no fake real-world position records are seeded.

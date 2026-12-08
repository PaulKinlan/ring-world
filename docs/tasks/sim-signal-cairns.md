---
id: sim-signal-cairns
title: "Player-placed signal cairns, Tier 1 phrase-wheel messages, and local persistence (#171)"
milestone: M2
wave: 13
package: packages/sim
owns:
  - packages/sim/src/cairns/**
  - packages/sim/src/index.ts               # additive re-exports only
  - packages/ui/src/panels/cairns/**        # dormant unless ?flags=signal-cairns is active
  - packages/ui/src/index.ts                # additive re-exports only (cairns event constant)
  - apps/web/src/cairns/**                  # OPFS/IDB private store, permalink codec, boot
  - apps/web/src/flags/signal-cairns.ts
  - apps/web/src/flags/signal-cairns.test.ts
  - apps/web/src/flags/signal-cairns.browser.test.ts
depends_on: [sim-atlas, app-atlas-store, ui-atlas-and-waypoints]
critical_path: false
size: M
design:
  - 07-world-addresses.md
  - 20-core-loop.md
  - 22-multiplayer.md
  - 28-lore-and-discovery.md
  - 30-accessibility.md
---

## Goal

Enable explorers to place persistent, trackable **Trail Cairns** (local landmarks, visible up
to 20 km) and **Signal Beacons** (regional/arch-scale relays, visible up to 500 km) behind
`?flags=signal-cairns`, carrying **Tier 1 zero-moderation composable phrase-wheel +
builder-glyph messages** (`[Direction] · [Subject] · [Distance] · [Builder Glyph]`, honoring
the recommended default of open choice **MP2** in `docs/design/22-multiplayer.md`). All
mutations flow through a deterministic, author-tagged op log (`author: 'local'` from v1 per
`22-multiplayer.md`) with protected-zone exclusion around generated landmarks and spawn
vistas, deterministic weathering patina, private OPFS persistence (with automatic IndexedDB /
memory fallback), exact `@arcward/address` permalink sharing, and one-click waypoint tracking
via the existing atlas/waypoint UI. Zero `@arcward/core` changes, zero manual Cloudflare
secrets or Durable Object provisioning, and zero free-text moderation risk are required in v1.

## Consumes

- `@arcward/core` (read-only, no contract edits):
  - `RingPos`, `RingSpec`, `RingKey`, `Feature`, `FeatureRef`, `Waypoint`, `absS`,
    `deltaPosS`, `floorMod`, `normalisePos`, `TILE_BASE_M`, `sectorKey`.
- `@arcward/sim`:
  - `System`, `World` (`packages/sim/src/core/types.ts`), `TICK_HZ`
    (`packages/sim/src/core/sim.ts`).
  - `ringKeyForSpec`, `FeatureSource`, `handleSetWaypoint` (`packages/sim/src/atlas/state.ts`).
  - `getPlayerGround`, `getPlayerState`, `isFullRingSpec` (`packages/sim/src/player/system.ts`),
    `EYE_HEIGHT_M` (`packages/sim/src/player/capsule.ts`).
  - `activeWater`, `isSurfaceWater`, `sharedRingContext` (`packages/sim/src/water/state.ts`).
  - `sectorCoordsAt` (`packages/sim/src/survey/arch.ts`).
- `@arcward/address`:
  - `formatAddress`, `parseAddress` (`packages/address/src/index.ts`) for generating exact
    `/r/<ring>/<sector>/<x>,<y>` permalinks for each cairn.
- `@arcward/obs`:
  - `obs.event`, `obs.count` for `cairns.place`, `cairns.remove`, `cairns.recharge`,
    `cairns.rejected`, and `cairns.store.rejected`.
- `@arcward/ui`:
  - `Panel`, `PanelContext`, `PanelInstance`, `discoverPanels` (`packages/ui/src/mount.ts`),
    `projectRingPosInto`, `ringCircumferenceM`, `ProjectedMarker`
    (`packages/ui/src/panels/waypoints/project.ts`), and adaptive scrim tokens
    (`packages/ui/src/scrim.ts`).
- `apps/web`:
  - `App` (`app.spec`, `app.readLiveView()`, `app.sim`), `FeatureFlag`
    (`apps/web/src/skeleton/flags.ts`), and the non-throwing debounced store discipline from
    `apps/web/src/atlas-store/store.ts`.

## Produces

Recommended 2-PR split so deterministic sim state/op-log and browser OPFS/UI wiring land
cleanly and independently:

### PR 1/2 — Deterministic signal-cairn op log, phrase-wheel codec, and sim system (`packages/sim`)

Additive exports from `packages/sim/src/index.ts` backed by `packages/sim/src/cairns/**`:

- `SIGNAL_CAIRNS_FLAG = 'signal-cairns'`.
- Constants & structured Tier 1 message model (`packages/sim/src/cairns/phrases.ts`):
  - Closed finite vocabularies (zero free-text strings; deterministic IDs never renumbered):
    - `CAIRN_DIRECTIONS`: `'here' | 'spinward' | 'antispinward' | 'port' | 'starboard' | 'up' | 'down'`.
    - `CAIRN_SUBJECTS`: `'water' | 'shelter' | 'passage' | 'overlook' | 'hatch' | 'ruin' | 'hazard' | 'camp' | 'cascade'`.
    - `CAIRN_DISTANCES`: `'near' | '40m' | '200m' | '1km' | 'far'`.
    - `CAIRN_GLYPHS`: `'relay' | 'compass' | 'arch' | 'wave' | 'ridge' | 'star' | 'gate' | 'eye'`.
  - `CairnPhrase { direction: CairnDirection; subject: CairnSubject; distance: CairnDistance; glyph: CairnGlyph }`.
  - `isValidCairnPhrase(raw: unknown): raw is CairnPhrase` and
    `formatCairnPhrase(phrase: Readonly<CairnPhrase>): string` (deterministic readable label).
  - Compact URL-safe token codec `encodeCairnPhraseCode(phrase): string` /
    `decodeCairnPhraseCode(code: string): CairnPhrase | null` (4-character base-36/index token
    for read-only permalink previews without introducing free text).
- Types & limits (`packages/sim/src/cairns/types.ts`):
  - `CairnKind = 'trail' | 'beacon'` (`TRAIL_VISIBLE_RANGE_M = 20_000`,
    `BEACON_VISIBLE_RANGE_M = 500_000`).
  - `MAX_TRAIL_CAIRNS_PER_RING = 64`, `MAX_BEACONS_PER_RING = 16`,
    `PROTECTED_ZONE_RADIUS_M = 35`, `MAX_CAIRN_PLACE_REACH_M = 12`,
    `CAIRN_PLACE_COOLDOWN_TICKS = 600` (10 s at 60 Hz for trail; `1800` / 30 s for beacon),
    `CAIRN_WEATHERING_WINDOW_S = 86_400` (24 sim-hours to full patina `1.0`).
  - `CairnRecord { id: string; kind: CairnKind; pos: RingPos; phrase: CairnPhrase; author: string; createdSimS: number; lastVisitedSimS: number; seq: number }`.
  - `CairnOp` union (`'place' | 'remove' | 'recharge'`), every op carrying `seq`, `author`
    (`'local'` in single-player per `22-multiplayer.md`), and `simTimeS`, plus versioned
    `CairnSnapshot { version: 1; ringKey: RingKey; nextSeq: number; cairns: CairnRecord[]; ops: CairnOp[] }`.
- Deterministic op-log & validation (`packages/sim/src/cairns/log.ts`):
  - `RingCairnLog` class supporting `applyPlace(...)`, `applyRemove(...)`, `applyRecharge(...)`,
    `computePatina(cairn, simTimeS): number` (pure `[0, 1]` clamp, zero wall-clock calls),
    `queryVisible(spec, origin, maxCount): readonly VisibleCairn[]` (uses float64 `deltaPosS`
    across `s = 0` seam, respects `TRAIL_VISIBLE_RANGE_M` / `BEACON_VISIBLE_RANGE_M`,
    deterministic tie-breaking by `kind === 'beacon'`, distance, and `id`),
    `exportSnapshot()`, and atomic `importSnapshot(raw)` (validates schema, `ringKey`,
    finite `RingPos`, closed phrase enums, and per-kind caps without mutating live state on
    tampered input).
  - Protected-zone & placement checker `validateCairnPlacement(...)`:
    - Rejects non-finite coordinates, positions beyond `MAX_CAIRN_PLACE_REACH_M` from player,
      points outside `[-widthM / 2, widthM / 2]`, points inside `PROTECTED_ZONE_RADIUS_M` of
      any notable feature (`FeatureSource`) or recorded spawn/overlook anchor, deep water
      (`depthM > 0.4 m`), or capacity/cooldown violations, returning structured rejection reason.
- Per-world runtime & auto-discovered system (`packages/sim/src/cairns/state.ts`,
  `packages/sim/src/cairns/system.ts`):
  - Auto-discovered `system` (`name: 'cairns'`, `order: 215`, immediately after `atlas` at
    `210`): O(1) zero-allocation no-op when `?flags=signal-cairns` is absent; when active,
    auto-recharges cairns the player walks within `8 m` of (clearing patina via a `'recharge'`
    op) and tracks dirty snapshot state.
  - Imperative APIs: `cairnsEnabled(world)`, `placeWorldCairn(world, req)`,
    `removeWorldCairn(world, id)`, `listWorldCairns(world)`, `exportWorldCairnSnapshot(world)`,
    `importWorldCairnSnapshot(world, snapshot)`, `setWorldCairnSpawnAnchor(world, pos)`.

### PR 2/2 — Private OPFS persistence, accessible HUD/phrase-wheel panel, and `?flags=signal-cairns` (`packages/ui`, `apps/web`)

- `packages/ui/src/panels/cairns/` (`panel.ts`, `cairns.test.ts`, `cairns.browser.test.ts`) +
  additive `SIGNAL_CAIRNS_EVENT` constant in `packages/ui/src/index.ts` (zero edits to
  `mount.ts` or `types.ts`):
  - Auto-discovered via `discoverPanels()`, staying completely dormant (`hidden`, zero DOM
    work) unless `?flags=signal-cairns` activates it via `SIGNAL_CAIRNS_EVENT`.
  - Renders:
    1. Lightweight projected screen markers for visible cairns/beacons (reusing
       `projectRingPosInto`, capped at 12 simultaneous markers, weathered opacity/glint
       scaling, `prefers-reduced-motion` compliant, zero layout shift).
    2. Keyboard-accessible `<dialog>` composer modal for placing a Trail Cairn or Signal
       Beacon using the 4-part Tier 1 phrase wheel (Direction / Subject / Distance / Glyph)
       with live preview text, WCAG 2.2 AA contrast (`>= 4.5:1`) using adaptive scrim tokens,
       and clean modal focus/Escape handling.
    3. Compact cairn inspector popover/card showing the formatted phrase, distance, patina
       state, and buttons for **Track as Waypoint**, **Copy Permalink**, and **Remove**.
- `apps/web/src/cairns/` (`store.ts`, `store.test.ts`, `permalink.ts`, `boot.ts`):
  - Private per-`RingKey` OPFS store (`navigator.storage.getDirectory()` under
    `arcward-cairns/<hash>.json`) with debounced writes (`5 s` + `pagehide` flush) and
    automatic IndexedDB / in-memory fallback when OPFS is unavailable; strictly isolated from
    shared-world state (`22-multiplayer.md`) and never rejects on storage failure.
  - Permalink builder & reader (`permalink.ts`) formatting `/r/<ring>/<sector>/<x>,<y>` via
    `@arcward/address`'s `formatAddress` plus optional validated `?cairn=<kind>.<code>`
    preview tag (strictly decoded through `decodeCairnPhraseCode`, never displaying raw text).
- `apps/web/src/flags/signal-cairns.ts` (+ `.test.ts` + `.browser.test.ts`):
  - Activated strictly behind `?flags=signal-cairns`; dynamically imports `apps/web/src/cairns/boot.ts`
    so default page startup pays `0` bundle/CPU cost; wires hotkey `KeyB` (strictly guarded
    against `dialog[open]`, typing targets, `repeat`, `ctrlKey`/`metaKey`/`altKey`/`shiftKey`,
    and `.aw-clean`) to open the cairn composer modal and bridges waypoint tracking cleanly.

## Steps

1. **PR 1/2 — Unit tests first (`packages/sim/src/cairns/cairns.test.ts`):**
   - Phrase-wheel validation, `formatCairnPhrase`, and `encodeCairnPhraseCode` /
     `decodeCairnPhraseCode` round-trips (rejecting arbitrary strings, out-of-range tokens,
     prototype-pollution keys).
   - `RingCairnLog` placement, removal, recharge, deterministic op-log replay bit-for-bit
     equivalence, `author: 'local'` tagging, per-kind capacity caps (`64` trail / `16` beacon),
     and cooldown enforcement.
   - Protected-zone rejection within `35 m` of notable features (`FeatureSource`) and spawn
     anchor, deep-water rejection (`depthM > 0.4 m`), rim-width clamping, and `s = 0` seam
     wraparound distance accuracy via `deltaPosS`.
   - Deterministic weathering patina (`0` fresh -> `1` after `86_400` sim-seconds, reset to
     `0` on proximity recharge).
   - Atomic `importSnapshot` validation (rejecting mismatched `ringKey`, invalid phrase IDs,
     `NaN` coordinates, or oversized arrays without mutating existing cairns).
   - Idle & active CPU micro-benchmark (`cairns.tick` idle `< 0.005 ms`, active with 80
     cairns `< 0.05 ms`, test guard at `10x` per `AGENTS.md` rule 9).
2. **PR 1/2 — Implement `packages/sim/src/cairns/**` and additive `packages/sim/src/index.ts` exports:**
   - Implement `phrases.ts`, `types.ts`, `log.ts`, `state.ts`, and `system.ts`.
   - Run `pnpm --filter @arcward/sim test`, `typecheck`, `lint`, and `node tools/check/src/cli.ts`.
3. **PR 2/2 — OPFS store, permalink codec, accessible UI panel, and flag hook:**
   - Implement `apps/web/src/cairns/{store,permalink,boot}.ts` with unit tests covering OPFS
     write/read/corrupt-file recovery, IndexedDB/memory fallback, `pagehide` flush, and
     permalink round-trip + invalid-token rejection.
   - Implement `packages/ui/src/panels/cairns/` with unit + Chromium browser tests verifying
     dormancy when flag is off, `projectRingPosInto` seam accuracy, WCAG 2.2 AA contrast
     (`>= 4.5:1`), modal `<dialog>` keyboard navigation & `Escape` restore, and `< 0.2 ms`
     panel update cost.
   - Implement `apps/web/src/flags/signal-cairns.ts` + unit/browser tests verifying `KeyB`
     modal/editable/modifier guards, placement -> persistence -> reload round-trip, and
     waypoint tracking; verify on Cloudflare preview URL with `?flags=signal-cairns` and
     record measurements in the session log.

## Definition of done

- All Node and Chromium tests in `packages/sim/src/cairns/**`,
  `packages/ui/src/panels/cairns/**`, `apps/web/src/cairns/**`, and
  `apps/web/src/flags/signal-cairns*.test.ts` pass cleanly, and `pnpm check` passes.
- **Zero-moderation Tier 1 guarantee (`22-multiplayer.md` MP2):** No free-text string input
  exists anywhere in `CairnPhrase`, `CairnOp`, `CairnSnapshot`, or `?cairn=` permalink codes;
  every label is rendered strictly from closed enum IDs.
- **Deterministic op-log discipline (`22-multiplayer.md`):**
  - Every `CairnOp` carries `seq`, `author` (`'local'`), and `simTimeS` (zero wall-clock
    `Date.now()` in `packages/sim/src/cairns/**`).
  - Replaying `ops` on a fresh `RingCairnLog` reproduces the exact cairn set bit-for-bit.
  - Protected-zone exclusion blocks placement within `35 m` of spawn anchors and notable
    features.
- **Performance budgets (recorded in session log):**
  - `cairns` sim system idle tick (flag off or 0 cairns): `< 0.005 ms` (`< 5 us`, zero heap
    allocations).
  - `cairns` sim system active tick (80 cairns): `< 0.05 ms` (test guard `10x` per
    `AGENTS.md` rule 9).
  - `cairns` UI panel update cost: `< 0.2 ms` per update, zero layout shift (`CLS = 0`).
- **Accessibility (`docs/design/30-accessibility.md`):**
  - Phrase-wheel `<dialog>` and cairn cards meet WCAG 2.2 AA contrast (`>= 4.5:1`), support
    full keyboard navigation without pointer lock, honor `prefers-reduced-motion`, and guard
    `KeyB` against open modals, editable elements, modifiers, repeat, and `.aw-clean`.
- Private OPFS persistence (with automatic fallback) survives reload on the same ring without
  ever throwing on unavailable/corrupt storage and remains strictly private to single-player.
- Switched on behind `?flags=signal-cairns` via `apps/web/src/flags/signal-cairns.ts`,
  verified on the preview URL, leaving default pages completely unchanged when the flag is
  absent.
- Zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/ui/src/mount.ts`, or
  `packages/ui/src/types.ts`, and zero manual Cloudflare secrets or server provisioning.

## Out of scope

- **Shared-world Durable Object sync & `/w/<ring>/...` multiplayer broadcast:** Deferred to
  M3 multiplayer region servers (`docs/design/22-multiplayer.md`), which will directly ingest
  this task's `CairnOp` format with authenticated player IDs replacing `'local'`.
- **Tier 2 filtered free-text expedition logs, player reporting, and moderator rollback UI:**
  Requires Paul's decision on **MP2** (`22-multiplayer.md`) and multiplayer accounts.
- **3D GPU mesh & optical glint beam rendering (`packages/render`):** Separate follow-up
  render pass consuming `VisibleCairn` poses once `sim-signal-cairns` lands (v1 uses
  cylindrical HUD markers via `projectRingPosInto` + atlas/waypoint integration).
- **Survey ray-snap (`E`) targeting cairns in `packages/sim/src/survey/`:** Follow-up hook
  once `sim-signal-cairns` lands on `main`.
- **Voice messages / Resonance Echo-Stones (`#193`) and general world artifacts (`#194`):**
  Separate M3 ideas.

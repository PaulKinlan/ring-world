---
id: physical-artifacts
title: "Physical world artifacts v1: deterministic river bottles and procedural wind chimes (#194)"
milestone: M2
wave: 14
package: packages/sim
owns:
  - packages/sim/src/artifacts/**
  - packages/sim/src/index.ts               # additive re-exports only
  - packages/audio/src/chimes/**
  - packages/audio/src/index.ts             # additive re-exports only
  - packages/ui/src/panels/artifacts/**     # dormant unless ?flags=physical-artifacts is active
  - packages/ui/src/index.ts                # additive re-exports only (artifacts event constants)
  - packages/ui/src/mount.browser.test.ts   # additive panel id entry only
  - apps/web/src/artifacts/**               # OPFS/IDB private store, chime audio bridge, boot
  - apps/web/src/flags/physical-artifacts.ts
  - apps/web/src/flags/physical-artifacts.test.ts
  - apps/web/src/flags/physical-artifacts.browser.test.ts
depends_on: [sim-signal-cairns, sim-water, audio-soundscape, ui-atlas-and-waypoints]
critical_path: false
size: M
design:
  - 07-world-addresses.md
  - 20-core-loop.md
  - 22-multiplayer.md
  - 25-audio.md
  - 28-lore-and-discovery.md
  - 30-accessibility.md
  - 35-water.md
---

## Goal

Enable explorers behind `?flags=physical-artifacts` to leave two zero-text, zero-moderation,
Ringworld-native tactile objects in the world (honoring open choice **MP2** in
`docs/design/22-multiplayer.md`):

1. **Deterministic River Bottles (`35-water.md`):** Drop a sealed bottle/lantern carrying a
   closed Tier 1 composable phrase code (reusing `CairnPhrase` from `sim-signal-cairns`) into
   any generated river or stream. Using `@arcward/core`'s `Water` flow field (`flowS`, `flowU`),
   the simulation deterministically advects each bottle downstream over simulated time—wrapping
   cleanly across the `s = 0` seam and settling onto sandbars/shores or pools when flow stalls—
   so an explorer can find a bottle kilometres downstream from its launch point and read both its
   origin sector and downstream distance traveled.
2. **Procedural Wind Chimes (`25-audio.md`):** Hang a tuned harmonic chime on dry ground or a
   cliff overlook using closed builder-scale (`'pentatonic' | 'dorian' | 'lydian' | 'harmonic'`)
   and material timbre (`'brass' | 'glass' | 'stone' | 'reed'`) enums. Synthesized 100%
   procedurally in `@arcward/audio` (zero recorded audio assets) from live wind strength and
   listener distance/stereo pan, you hear a fellow traveler's chime ringing on the wind before
   you spot it.

All mutations flow through a deterministic, author-tagged op log (`author: 'local'` from v1 per
`22-multiplayer.md`, zero `Date.now()` in sim) with `35 m` protected-zone exclusion around
notable landmarks and spawn overlooks, per-ring capacity caps, deterministic weathering patina,
private per-`RingKey` OPFS/IndexedDB/memory persistence, exact `@arcward/address` permalink
sharing, and WCAG 2.2 AA visual/caption indicators. Zero `@arcward/core` changes, zero
`pnpm-lock.yaml` changes, zero manual Cloudflare secrets or Durable Object provisioning, and
zero free-text moderation surface are required in v1.

## Consumes

- `@arcward/core` (read-only, no contract edits):
  - `RingPos`, `RingSpec`, `RingKey`, `Water`, `WaterSample`, `WaterKind`, `Feature`,
    `FeatureRef`, `absS`, `deltaPosS`, `normalisePos`, `TILE_BASE_M`.
- `@arcward/sim`:
  - `System`, `World` (`packages/sim/src/core/types.ts`), `TICK_HZ`
    (`packages/sim/src/core/sim.ts`).
  - `CairnPhrase`, `isValidCairnPhrase`, `formatCairnPhrase`, `encodeCairnPhraseCode`,
    `decodeCairnPhraseCode` (`packages/sim/src/cairns/phrases.ts`).
  - `activeWater`, `isSurfaceWater` (`packages/sim/src/water/state.ts`).
  - `FeatureSource` (`packages/sim/src/atlas/state.ts`).
- `@arcward/ringspec`:
  - `ringKey` (`packages/ringspec/src/index.ts`) for per-ring private persistence keys.
- `@arcward/address`:
  - `formatAddress` (`packages/address/src/index.ts`) for exact `/r/<ring>/<sector>/<x>,<y>`
    artifact permalinks.
- `@arcward/audio`:
  - `windStrength`, `windCutoffHz`, `windGain` (`packages/audio/src/wind-params.ts`),
    `AudioHandle` / Web Audio `AudioWorklet` conventions (`packages/audio/src/start.ts`,
    `packages/audio/src/soundscape/shared.ts`), and `SOUNDSCAPE_CUE_COOLDOWN_MS`
    (`packages/audio/src/soundscape/cues.ts`).
- `@arcward/obs`:
  - `obs.event`, `obs.count` for `artifacts.place`, `artifacts.remove`, `artifacts.bottle.settle`,
    `artifacts.rejected`, and `artifacts.store.rejected`.
- `@arcward/ui`:
  - `Panel`, `PanelContext`, `PanelInstance`, `discoverPanels` (`packages/ui/src/mount.ts`),
    `projectRingPosInto`, `ringCircumferenceM`, `ProjectedMarker`
    (`packages/ui/src/panels/waypoints/project.ts`), adaptive scrim tokens
    (`packages/ui/src/scrim.ts`), and `AUDIO_SOUNDSCAPE_CUE_EVENT` (optional directional visual
    caption chime ping when `audio-captions` is active).
  - Note: `@arcward/ui` does **not** depend on `@arcward/sim` or `@arcward/audio`; the UI panel
    receives structural marker/status data exclusively via `PHYSICAL_ARTIFACTS_EVENT` bridged
    by `apps/web/src/artifacts/boot.ts`.
- `apps/web`:
  - `App` (`app.spec`, `app.sim`, `app.address`, `app.readLiveView()`, `app.readCurrentView()`,
    `app.onRingChange`, `app.exitPointerLock`), `FeatureFlag` (`apps/web/src/skeleton/flags.ts`),
    `sectorOf` (`apps/web/src/world.ts`), and the non-throwing private OPFS -> IDB -> memory
    persistence discipline established in `apps/web/src/cairns/store.ts`.

## Produces

Recommended 3-PR split so deterministic sim advection/op-log, procedural `@arcward/audio` chime
synthesis, and browser UI/OPFS/flag wiring each land cleanly and independently:

### PR 1/3 — Deterministic river-bottle advection, wind-chime catalog, and op-log sim system (`packages/sim`)

Additive exports from `packages/sim/src/index.ts` backed by `packages/sim/src/artifacts/**`:

- `PHYSICAL_ARTIFACTS_FLAG = 'physical-artifacts'`.
- Closed finite vocabularies & limits (`packages/sim/src/artifacts/types.ts`):
  - `ArtifactKind = 'bottle' | 'chime'`.
  - `CHIME_SCALES = ['pentatonic', 'dorian', 'lydian', 'harmonic'] as const`.
  - `CHIME_MATERIALS = ['brass', 'glass', 'stone', 'reed'] as const`.
  - `MAX_BOTTLES_PER_RING = 32`, `MAX_CHIMES_PER_RING = 32`,
    `ARTIFACT_PROTECTED_RADIUS_M = 35`, `MAX_ARTIFACT_PLACE_REACH_M = 12`,
    `BOTTLE_VISIBLE_RANGE_M = 4_000`, `CHIME_VISIBLE_RANGE_M = 6_000`,
    `CHIME_AUDIBLE_RANGE_M = 180`, `BOTTLE_MIN_LAUNCH_DEPTH_M = 0.15`,
    `BOTTLE_MIN_FLOW_SPEED_MPS = 0.05`, `BOTTLE_MAX_STEP_SPEED_MPS = 6.0`,
    `BOTTLE_DRIFT_FACTOR = 0.85`, `ARTIFACT_COOLDOWN_TICKS = 600` (10 s at 60 Hz),
    `ARTIFACT_WEATHERING_WINDOW_S = 86_400`, `ARTIFACT_SNAPSHOT_VERSION = 1`,
    `ARTIFACT_MAX_OP_HISTORY = 256`.
  - `BottleState = 'drifting' | 'beached'`.
  - `BottleRecord` (`id`, `kind: 'bottle'`, `originPos`, `pos`, `phrase: CairnPhrase`, `state`,
    `traveledM`, `author`, `createdSimS`, `lastSimS`, `seq`) and `ChimeRecord` (`id`,
    `kind: 'chime'`, `pos`, `scale`, `material`, `author`, `createdSimS`, `seq`).
  - `ArtifactOp` (`'place-bottle' | 'place-chime' | 'remove'`), every op carrying `seq`,
    `author` (`'local'` in single-player), and `simTimeS`, plus versioned `ArtifactSnapshot`.
- Deterministic river advection (`packages/sim/src/artifacts/advect.ts`):
  - Pure `stepRiverBottle(bottle, spec, water, dtS): boolean` using RK2 midpoint sampling of
    `water.waterAt(ts0, s, u)` (`flowS`, `flowU`), clamping speed to `BOTTLE_MAX_STEP_SPEED_MPS`
    and sub-stepping any large `dtS` (e.g., catch-up after reload, capped at `3600` sim-seconds
    per catch-up pass in bounded `2 s` steps so main/sim threads never stall), wrapping across
    `s = 0` via `normalisePos`, clamping `u` inside `[-widthM / 2, widthM / 2]`, and snapping
    `h = sample.surfaceM`.
  - Transitions cleanly from `'drifting'` to `'beached'` (emitting `artifacts.bottle.settle`)
    when entering dry ground (`!isSurfaceWater(sample.kind)` or `depthM < 0.05`) or still water
    (`hypot(flowS, flowU) < BOTTLE_MIN_FLOW_SPEED_MPS`) for two consecutive steps, or reaching
    sea (`kind === 'sea'`), keeping a deterministic resting `RingPos`.
  - Zero wall-clock calls (`Date.now()` / `performance.now()`) and zero banned `Math.*` functions
    (using `@arcward/detmath` or explicit `Math.sqrt` only where permitted by `tools/check`).
- Deterministic op-log, placement validation, and sim system (`packages/sim/src/artifacts/{log,state,system}.ts`):
  - `validateArtifactPlacement(...)`:
    - For `'bottle'`: requires finite `RingPos` within `12 m` of player, closed valid
      `CairnPhrase`, surface water (`kind === 'river' | 'stream'` with
      `depthM >= BOTTLE_MIN_LAUNCH_DEPTH_M`), outside `35 m` protected zones around landmarks
      and spawn anchor (using `deltaPosS` across `s = 0`), respecting cooldown and `32`-bottle cap.
    - For `'chime'`: requires finite `RingPos` within `12 m` of player, closed valid `ChimeScale`
      and `ChimeMaterial`, dry ground (`!isSurfaceWater` or `depthM <= 0.4 m`), outside `35 m`
      protected zones, respecting cooldown and `32`-chime cap.
  - `RingArtifactLog` (`applyPlaceBottle`, `applyPlaceChime`, `applyRemove`, `stepDrifting`,
    `queryVisible`, `queryAudibleChimes(spec, listenerPos, listenerYaw)`, `exportSnapshot`,
    atomic `importSnapshot(raw, circumferenceM)`).
  - Auto-discovered `artifacts` system (`order: 216`, right after `cairns` at `215`): O(1)
    zero-allocation no-op when `?flags=physical-artifacts` is absent or 0 drifting bottles exist;
    steps active drifting bottles deterministically at `1 / TICK_HZ` when enabled.

### PR 2/3 — Procedural modal wind-chime synthesizer (`packages/audio`)

Additive exports from `packages/audio/src/index.ts` backed by `packages/audio/src/chimes/**`:

- `CHIME_SNAPSHOT_BYTES`, `ChimeScale`, `ChimeMaterial`, `ChimeParams`, `ChimeTargets`,
  `emptyChimeParams`, `sanitizeChimeParams`, `computeChimeTargets`, `createChimeBuffer`,
  `chimeViews`, `writeChimeParams`, `readChimeParams` (`packages/audio/src/chimes/params.ts`,
  `shared.ts`):
  - Lock-free `SharedArrayBuffer` seqlock matching `packages/audio/src/soundscape/shared.ts`
    (with non-shared fallback), carrying nearest active chime `{ scaleId, materialId, gain,
    pan, windStrength, gustStrength, seed, mono }`.
  - Pure `scaleFrequenciesHz(scale, seed): readonly number[]` mapping closed builder scales to
    deterministic 5-tube fundamental frequencies in `[330, 1480] Hz` (e.g. pentatonic, Dorian,
    Lydian, harmonic series) with material-specific overtone ratios and decay constants (`brass`,
    `glass`, `stone`, `reed`).
- Procedural DSP voice & AudioWorklet (`packages/audio/src/chimes/{voice,worklet,start}.ts`):
  - `ChimeVoice`: 5 damped 2-pole modal resonators (`y[n] = a1*y[n-1] + a2*y[n-2] + excitation`)
    excited by deterministic xorshift32 wind-gust strikes whose rate and velocity scale smoothly
    with `windStrength` and `gustStrength` (exact silence `0.0` when `gain === 0` or
    `windStrength < 0.03`), stereo equal-power panning (or mono collapse when `mono === true`),
    soft-clipped peak ceiling (`<= 0.5`), and **zero heap allocations per 128-frame quantum**.
  - `startChimeAudio(opts)`: loads `chimes/worklet.ts`, supports `AudioContext` unlock/resume,
    idempotent `teardown` on `processorerror`, and clean `stop()`.
  - Zero external audio files; 100% deterministic unit-testable in Node + Chromium.

### PR 3/3 — Private OPFS/IDB persistence, dormant UI panel, audio bridge, and `?flags=physical-artifacts` (`packages/ui`, `apps/web`)

- `packages/ui/src/panels/artifacts/` (`types.ts`, `panel.ts`, `artifacts.test.ts`,
  `artifacts.browser.test.ts`) + additive `PHYSICAL_ARTIFACTS_EVENT` /
  `PHYSICAL_ARTIFACTS_ACTION_EVENT` exports in `packages/ui/src/index.ts` (zero edits to
  `mount.ts` or `types.ts`; 1-line `'artifacts'` entry in `packages/ui/src/mount.browser.test.ts`):
  - Auto-discovered via `discoverPanels()` (`id: 'artifacts'`, `area: 'bottom-left'`,
    `order: 55`), completely dormant (`hidden`, zero DOM nodes, zero rAF) unless activated via
    `PHYSICAL_ARTIFACTS_EVENT`.
  - Renders up to `12` projected markers (`projectRingPosInto`) distinguishing River Bottles
    (drifting/beached badge + downstream distance) and Wind Chimes (scale/material badge +
    subtle visual chime ring when audible, respecting `prefers-reduced-motion`).
  - Keyboard-accessible `<dialog>` composer (`showModal()`, WCAG 2.2 AA contrast `>= 4.5:1`,
    zero free-text inputs) switching cleanly between **Drop River Bottle** (reuses the 4-part
    Tier 1 phrase wheel) and **Hang Wind Chime** (builder scale + material timbre pickers), plus
    an inspector card with **Track as Waypoint**, **Copy Permalink**, and **Remove**.
- `apps/web/src/artifacts/` (`store.ts`, `store.test.ts`, `permalink.ts`, `boot.ts`):
  - Private per-`RingKey` OPFS store (`arcward-artifacts/<fnv1a-hex>.json`) with automatic
    IndexedDB (`arcward-artifacts`) -> in-memory fallback, `5 s` debounced writes + `pagehide`
    flush, and atomic `RingArtifactLog.importSnapshot` validation.
  - Permalink builder/parser (`permalink.ts`) formatting `/r/<ring>/<sector>/<x>,<y>` via
    `@arcward/address` plus strictly validated `?artifact=bottle.<code>` or
    `?artifact=chime.<scale>.<material>` read-only preview tokens (never raw text).
  - `attachPhysicalArtifacts(app)`: owns `RingArtifactLog`, advances drifting bottles against
    local `createWater(ringContext(spec))` (lazily created on first bottle drop so chime-only
    sessions pay zero water-network setup cost), drives `startChimeAudio` from the nearest
    audible chime (`<= 180 m`) + local wind strength/stereo pan (with optional visual caption
    event for accessibility when audio is muted), handles `app.onRingChange` hot-swap isolation,
    and binds collision-free hotkey **`KeyY`** (strictly guarded against `dialog[open]`,
    editable targets, modifiers, `repeat`, and `.aw-clean`).
- `apps/web/src/flags/physical-artifacts.ts` (+ `.test.ts` + `.browser.test.ts`):
  - Lazy dynamic import of `../artifacts/boot.ts` so default pages pay `0` bundle/CPU cost.

## Steps

1. **PR 1/3 — Unit tests & deterministic sim (`packages/sim/src/artifacts/**`):**
   - Write tests first covering:
     - River bottle launch validation (requires `river`/`stream` with `depthM >= 0.15 m`, rejects
       dry ground, protected zones within `35 m` across `s = 0`, invalid phrase enums, caps,
       and cooldowns).
     - Deterministic RK2 river advection across real generated river segments and synthetic
       `s = 0`-wrapping channels: monotonic downstream travel, exact replay equivalence,
       deterministic `'beached'` settling on stalls/shores/sea, and bounded reload catch-up.
     - Wind chime placement validation (dry ground, closed scale/material enums, protected
       zones, caps) and `queryAudibleChimes` stereo pan/attenuation across `s = 0`.
     - Atomic `importSnapshot` validation and idle/active CPU micro-benchmarks.
   - Implement `types.ts`, `advect.ts`, `log.ts`, `state.ts`, `system.ts`, and additive exports
     in `packages/sim/src/index.ts`.
   - Run `pnpm --filter @arcward/sim test`, `typecheck`, `lint`, and `node tools/check/src/cli.ts`.
2. **PR 2/3 — Procedural wind chimes (`packages/audio/src/chimes/**`):**
   - Write Node + Chromium tests covering seqlock zero-torn-read concurrency (using worker
     readiness handshake, not fixed short spin timeouts), exact silence at `gain === 0` or calm
     wind, finite peak-bounded harmonic output across all 4 scales × 4 materials, stereo pan /
     mono collapse, idempotent `processorerror` teardown, and `< 0.15 ms` per 128-frame quantum.
   - Implement `params.ts`, `shared.ts`, `voice.ts`, `worklet.ts`, `start.ts`, and additive
     exports in `packages/audio/src/index.ts`.
   - Run `pnpm --filter @arcward/audio test`, `typecheck`, `lint`, and `node tools/check/src/cli.ts`.
3. **PR 3/3 — Dormant UI panel, private OPFS/IDB store, permalinks, and `?flags=physical-artifacts`:**
   - Implement `packages/ui/src/panels/artifacts/**`, `apps/web/src/artifacts/**`, and
     `apps/web/src/flags/physical-artifacts*` with unit + Chromium tests verifying dormancy,
     WCAG 2.2 AA contrast (`>= 4.5:1`), `<dialog>` Escape focus restore, `KeyY` hotkey guards,
     OPFS/IDB/corrupt-file recovery, permalink validation, and `< 0.2 ms` panel update cost.
   - Verify live on the Cloudflare preview URL with `?flags=physical-artifacts` (dropping a
     bottle in a river, watching it drift downstream, hanging a wind chime on a dry ridge,
     reloading to confirm private persistence) and record measurements in the session log.

## Definition of done

- All Node and Chromium tests in `packages/sim/src/artifacts/**`,
  `packages/audio/src/chimes/**`, `packages/ui/src/panels/artifacts/**`,
  `apps/web/src/artifacts/**`, and `apps/web/src/flags/physical-artifacts*.test.ts` pass, and
  `pnpm check` passes.
- **Zero-moderation Tier 1 guarantee (`22-multiplayer.md` MP2):** Zero free-text inputs exist in
  bottle phrases, chime settings, op logs, snapshots, or `?artifact=` permalinks.
- **Deterministic op-log & river advection (`22-multiplayer.md`, `35-water.md`):**
  - Every `ArtifactOp` carries `seq`, `author: 'local'`, and `simTimeS` (zero `Date.now()` in
    `packages/sim/src/artifacts/**`).
  - Given identical `RingSpec`, `Water`, and `dtS` sequence, bottle positions and `traveledM`
    reproduce bit-for-bit across runs, including across the `s = 0` seam.
  - Protected zones (`35 m`) block placement near notable features and spawn overlooks.
- **Procedural audio discipline (`25-audio.md`):**
  - Zero recorded audio assets; `ChimeVoice` performs zero heap allocations per 128-frame
    quantum, outputs exact `0` when silent, and stays finite and peak-bounded (`<= 0.5`).
- **Performance budgets (recorded in session log):**
  - `artifacts` sim system idle tick (flag off or 0 drifting bottles): `< 0.005 ms` (`< 5 us`,
    zero allocations); active tick (32 drifting bottles): `< 0.10 ms` (CI test guard at `10x`
    per `AGENTS.md` rule 9).
  - `ChimeVoice` audio render quantum (128 samples): `< 0.15 ms` (CI test guard at `10x`).
  - `artifacts` UI panel dormant: `< 0.002 ms/frame`; active (12 markers): `< 0.20 ms` per
    update, `CLS = 0`.
- **Accessibility (`docs/design/30-accessibility.md`):**
  - `<dialog>` composer and inspector cards meet WCAG 2.2 AA contrast (`>= 4.5:1`), support
    full keyboard operation with `Escape` focus restore, honor `prefers-reduced-motion` and
    `forced-colors`, guard `KeyY` against `dialog[open]`, editable elements, modifiers, `repeat`,
    and `.aw-clean`, and surface visual chime cues when audio is muted.
- Private OPFS/IDB/memory persistence survives reload on the same ring without throwing on
  unavailable/corrupt storage.
- Switched on strictly behind `?flags=physical-artifacts` with zero default-page cost and zero
  edits to `@arcward/core`, `pnpm-lock.yaml`, `packages/ui/src/mount.ts`, `packages/ui/src/types.ts`,
  or `apps/web/src/app.ts`, and zero manual Cloudflare secrets.

## Out of scope

- **Shared-world Durable Object sync (`/w/<ring>/...`):** Deferred to M3 multiplayer region
  servers (`22-multiplayer.md`), which will directly ingest this task's `ArtifactOp` records.
- **Field Notebooks / Collaborative Summit Guestbooks (free-text / sketched pages) and
  Viewfinder / Window Stones (persisted postcard image blobs):** Deferred until Paul's decision
  on **MP2** (`22-multiplayer.md`) moderation tiers and shared blob storage quotas.
- **Transplanted Flora / Living Memorials (`12-living-world.md`):** Separate follow-up task
  integrating with `packages/worldgen/src/ecology/` and `packages/render/src/trees/`.
- **3D GPU meshes for floating bottles and swaying wind chimes (`packages/render`):** Follow-up
  instanced render pass once `physical-artifacts` lands (v1 uses projected HUD markers +
  procedural spatial audio).
- **Voice Echo-Stones (`#193`):** Separate audio-recording/moderation M3 idea.

---
id: world-markings
title: "Discoverable surface markings, Stamp & Stencil Kit, projected WebGPU decals, and local persistence (#172)"
milestone: M2
wave: 13
package: packages/sim
owns:
  - packages/sim/src/markings/**
  - packages/sim/src/index.ts                       # additive re-exports only
  - packages/render/src/world-markings/**           # projected decal pass + procedural stamp atlas + workbench
  - packages/render/src/index.ts                    # additive re-exports only (types + pass export)
  - packages/ui/src/panels/world-markings/**        # dormant Stamp & Stencil palette panel unless flag active
  - packages/ui/src/index.ts                        # additive re-exports only (world-markings event constant)
  - apps/web/src/world-markings/**                  # OPFS/IDB private store, render MessagePort bridge, boot
  - apps/web/src/workers/render.ts                  # additive hook composition for markings port bridge only
  - apps/web/src/flags/world-markings.ts
  - apps/web/src/flags/world-markings.test.ts
  - apps/web/src/flags/world-markings.browser.test.ts
depends_on:
  - sim-digging
  - render-hifi-integration
  - app-atlas-store
  - ui-onboarding-and-privacy
  - worldgen-notable-features
critical_path: false
size: M
design:
  - 10-digging-and-building.md
  - 16-caves-and-underground.md
  - 22-multiplayer.md
  - 28-lore-and-discovery.md
  - 30-accessibility.md
  - 34-rendering-pipeline.md
---

## Goal

Allow explorers to leave tactile, discoverable surface markings and "cave paintings" directly
on rock cliffs, canyon walls, cave interiors (`16-caves-and-underground.md`), and exposed
builder foundation slabs (`10-digging-and-building.md`) behind `?flags=world-markings`. To
honor the zero-moderation default of `docs/design/22-multiplayer.md` (**MP2**), v1 ships
strictly with the **Stamp & Stencil Kit** — a curated closed vocabulary of mineral handprints,
directional arrows, camp/water/danger tallies, sun/eclipse/arch motifs, flora/fauna silhouettes,
and builders' script glyphs (`28-lore-and-discovery.md`) rendered in natural mineral pigments
(ochre, chalk, charcoal, copper-oxide, iron-red, and subtle bioluminescent spore-ink for dark
caves). Markings are stored as lightweight, multiplayer-ready, author-tagged surface decal ops
(`author: 'local'` in single-player, zero wall-clock `Date.now()` in sim) anchored to
`(RingPos, normal, tangent, radiusM, pigment, stampId, simTimeS)` with protected-landmark
exclusions, per-cell density caps, sheltered-vs-exposed weathering, private per-`RingKey`
OPFS/IndexedDB persistence, and a depth-projected WebGPU decal pass (`<= 0.15 ms` Metal 3 GPU
budget, `0.000 ms` when off or empty). Zero `@arcward/core` edits, zero `packages/ui/src/mount.ts`
or `types.ts` edits, zero external image downloads, and zero manual Cloudflare secrets are
required.

## Consumes

- `@arcward/core` (read-only, no contract edits):
  - `RingPos`, `RingSpec`, `RingKey`, `MaterialId`, `absS`, `deltaPosS`, `floorMod`,
    `normalisePos`, `TILE_BASE_M`, `PASS_ORDER`, `FRAME_UNIFORMS_WGSL`, `FrameContext`,
    `RenderPass`, `RenderPassFactory`.
- `@arcward/worldgen`:
  - `RingContext`, `VolumeStore`, `raycastGround`, `raycastVolume`, `sampleVolumeInto`,
    `baseDensityAt`, `heightAt`, `featuresNear`, `FeatureSource`-compatible notable-feature
    queries (`packages/worldgen/src/features/index.ts`).
- `@arcward/sim`:
  - `System`, `World`, `View` (`packages/sim/src/core/types.ts`), `TICK_HZ`
    (`packages/sim/src/core/sim.ts`).
  - `digRaycastView`, `MAX_DIG_REACH_M` (`packages/sim/src/digging/raycast.ts`),
    `getActiveDigVolume` (`packages/sim/src/digging/state.ts`).
  - `ringKeyForSpec`, `FeatureSource` (`packages/sim/src/atlas/state.ts`),
    `sharedRingContext` (`packages/sim/src/water/state.ts`), `isFullRingSpec`
    (`packages/sim/src/player/system.ts`), `viewDirection` (`packages/sim/src/survey/arch.ts`).
- `@arcward/render`:
  - `discoverPasses` (`packages/render/src/frame/passes.ts`), `HifiFrameContext`
    (`packages/render/src/frame/hifi-hooks.ts`), `ColorPassCoalescer`
    (`packages/render/src/frame/coalesce.ts`), `SCENE_COLOR_FORMAT`
    (`packages/render/src/frame/targets.ts`), `OCTAHEDRAL_WGSL`
    (`packages/render/src/wgsl/octahedral.ts`), `CYLINDER_MATH_WGSL`
    (`packages/render/src/wgsl/cylinder.ts`), `lightSampleAtVec4` (respecting the Metal 3
    `array<...>` by-value lint in `tools/check/src/wgsl.ts`).
- `@arcward/obs`:
  - `obs.event`, `obs.count` for `markings.place`, `markings.remove`, `markings.rejected`,
    and `markings.store.rejected`.
- `@arcward/ui`:
  - `Panel`, `PanelContext`, `PanelInstance`, `discoverPanels` (`packages/ui/src/mount.ts`),
    and adaptive scrim CSS tokens (`packages/ui/src/scrim.ts`).
- `apps/web`:
  - `App`, `AppOptions`, `defaultWorkers` (`apps/web/src/app.ts`), `FeatureFlag`
    (`apps/web/src/skeleton/flags.ts`), `startRenderWorker` / `RenderWorkerHooks.onPasses`
    (`apps/web/src/workers/render.ts`), and the non-throwing debounced persistence discipline
    from `apps/web/src/atlas-store/store.ts`.

## Produces

Recommended 3-PR split so deterministic sim ops, WebGPU projected decals, and browser
OPFS/UI wiring land cleanly and independently:

### PR 1/3 — Deterministic surface-marking op log, Stamp & Stencil vocabulary, and sim system (`packages/sim`)

Additive exports from `packages/sim/src/index.ts` backed by `packages/sim/src/markings/**`:

- `WORLD_MARKINGS_FLAG = 'world-markings'`.
- Closed Stamp & Stencil Kit + Mineral Pigment vocabulary (`packages/sim/src/markings/catalog.ts`):
  - Zero free-text strings; stable deterministic integer atlas indices (`0..15`, never renumbered):
    - `MARKING_STAMPS` (16 motifs matching a 4×4 procedural atlas):
      - Explorer marks (`0..7`): `'handprint'`, `'arrow'`, `'water-tally'`, `'camp-tally'`,
        `'danger-tally'`, `'arch-motif'`, `'eclipse-motif'`, `'flora-silhouette'`.
      - Builders' script glyphs (`8..15`, `28-lore-and-discovery.md`): `'glyph-water'`,
        `'glyph-station'`, `'glyph-passage'`, `'glyph-plates'`, `'glyph-foundation'`,
        `'glyph-shelter'`, `'glyph-danger'`, `'glyph-star'`.
    - `MARKING_PIGMENTS` (6 natural mineral pigments):
      - `'ochre'` (warm iron-oxide earth, matte), `'chalk'` (pale calcium carbonate, matte),
        `'charcoal'` (carbon soot, deep matte), `'copper-oxide'` (verdigris mineral patina),
        `'iron-red'` (hematite rust-red), `'spore-ink'` (faint bioluminescent cave lichen/mineral
        ink with emissive response in dark underground spaces).
  - `MarkingStampId`, `MarkingPigmentId`, `MarkingStampMeta`, `MarkingPigmentSpec`,
    `isValidStampId(raw)`, `isValidPigmentId(raw)`.
- Types & placement limits (`packages/sim/src/markings/types.ts`):
  - `MARKING_MIN_RADIUS_M = 0.2`, `MARKING_MAX_RADIUS_M = 1.5`,
    `MARKING_DEFAULT_RADIUS_M = 0.55`, `MAX_MARKING_REACH_M = 8` (arm/pole reach on cliffs and
    cave ceilings), `MARKING_CELL_SIZE_M = 2000` (aligned to 2 km region grid in `22-multiplayer.md`),
    `MAX_MARKINGS_PER_CELL = 32`, `MAX_MARKINGS_PER_RING = 256`,
    `MARKING_PROTECTED_RADIUS_M = 25` (keeps spawn vistas and notable landmarks uncluttered),
    `MARKING_PLACE_COOLDOWN_TICKS = 60` (1 s at 60 Hz),
    `MARKING_EXPOSED_WEATHERING_S = 172_800` (48 sim-hours outdoors),
    `MARKING_SHELTER_WEATHERING_SCALE = 0.1` (10× slower weathering in sheltered caves/overhangs).
  - `WorldMarkingRecord`:
    `{ id: string; pos: RingPos; normal: readonly [number, number, number]; tangent: readonly [number, number, number]; radiusM: number; stampId: MarkingStampId; pigment: MarkingPigmentId; sheltered: boolean; author: string; createdSimS: number; seq: number }`.
  - `WorldMarkingOp` union (`'stamp' | 'erase'`), every op carrying `seq`, `author` (`'local'`
    in single-player per `22-multiplayer.md`), and `simTimeS`, plus versioned
    `WorldMarkingSnapshot { version: 1; ringKey: RingKey; nextSeq: number; markings: WorldMarkingRecord[]; ops: WorldMarkingOp[] }`.
- Deterministic surface anchor sampler (`packages/sim/src/markings/surface.ts`):
  - `sampleMarkingSurface(ctx, store, view, maxReachM?)`: casts a short-range ray via
    `digRaycastView` (`<= MAX_MARKING_REACH_M`), computes a deterministic unit surface normal
    via central finite differences on `sampleVolumeInto` (when an edited volume exists) or
    `baseDensityAt` / `heightAt` (on untouched rock, cliffs, and caves), constructs an
    orthonormal tangent aligned to the player's view-up / stamp roll angle, and evaluates
    `sheltered` (true when solid rock overhead exists within `24 m` via upward `baseDensityAt`
    probe — e.g. caves, overhangs, and undercroft chambers). Rejects water surfaces and
    non-finite poses cleanly.
- Deterministic op log & validation (`packages/sim/src/markings/log.ts`):
  - `RingMarkingLog` with `applyStamp(...)`, `applyErase(...)`,
    `computeWeathering(record, simTimeS): number` (pure `[0, 1]` clamp, zero `Date.now()`),
    `queryNearby(spec, origin, maxDistM, maxCount): readonly VisibleWorldMarking[]` (float64
    `deltaPosS` across `s = 0` seam, deterministic distance + `id` ordering),
    `exportSnapshot()`, and atomic `importSnapshot(raw)` (validates version, `ringKey`,
    finite unit `normal`/`tangent`, closed `stampId`/`pigment` enums, `radiusM` bounds, and
    per-cell/per-ring caps without mutating live state on invalid data).
  - `validateMarkingPlacement(...)`: enforces reach, finite unit frame, ring width band
    `[-widthM / 2, widthM / 2]`, protected-zone exclusion (`MARKING_PROTECTED_RADIUS_M` around
    notable features and spawn anchors), per-2 km-cell density cap (`MAX_MARKINGS_PER_CELL`),
    ring cap (`MAX_MARKINGS_PER_RING`), and cooldown.
- Per-world runtime & auto-discovered system (`packages/sim/src/markings/state.ts`,
  `packages/sim/src/markings/system.ts`):
  - Auto-discovered `system` (`name: 'markings'`, `order: 218`, O(1) zero-allocation no-op when
    `?flags=world-markings` is off).
  - Imperative APIs: `markingsEnabled(world)`, `stampWorldMarking(world, req)`,
    `eraseWorldMarking(world, id)`, `listWorldMarkings(world)`,
    `exportWorldMarkingSnapshot(world)`, `importWorldMarkingSnapshot(world, snapshot)`,
    `setWorldMarkingSpawnAnchor(world, pos)`.

### PR 2/3 — Procedural Stamp Atlas & Projected WebGPU Decal Pass (`packages/render`)

Additive exports from `packages/render/src/index.ts` backed by `packages/render/src/world-markings/**`:

- `WORLD_MARKINGS_FLAG = 'world-markings'`.
- `WORLD_MARKINGS_PASS_ORDER = PASS_ORDER.groundcover + 5` (`245` — strictly after opaque
  `terrain` `200`, `digging` `205`, `trees` `220`, `groundcover` `240`, and strictly before
  `sky` `260`, `sceneCopy` `270`, `reflections` `275`, `water` `280`, `atmosphere` `300`,
  `clouds` `310`, `resolve` `800`, and `post` `850` so markings automatically appear in water
  reflections, refraction, aerial perspective, TAA, and cave spore-ink HDR bloom).
- Deterministic CPU procedural stamp atlas (`packages/render/src/world-markings/atlas.ts`):
  - `buildStampAtlasTexture(size = 512): { width: number; height: number; data: Uint8Array }`:
    generates a deterministic 4×4 grid of 16 `128×128` `r8unorm` stencil tiles (`256 KB` VRAM,
    zero network downloads) with crisp SDF silhouettes plus deterministic mineral-grain edge
    stipple so stamps read as hand-applied pigment rather than flat UI icons.
- Projected OBB decal pass (`packages/render/src/world-markings/pass.ts`, `decal.wgsl`,
  `types.ts`, `workbench.ts`):
  - Auto-discovered by `discoverPasses()` (`export const flag = WORLD_MARKINGS_FLAG`).
  - `WorldMarkingsPass` implements `RenderPass` with `setMarkings(items: readonly WorldMarkingRenderItem[])`:
    - **Zero overhead when idle:** When `visibleCount === 0` (untouched ring or no markings
      within draw distance `160 m`), `encode()` returns immediately before opening any render
      pass or writing GPU buffers (`0.000 ms` GPU, zero per-frame allocations).
    - **Depth-projected OBB rendering (handles cliffs, curved cave walls, and `DiggingPass`
      meshes without z-fighting):** Renders instanced unit bounding boxes (capped at
      `MAX_VISIBLE_DECALS = 64` nearest camera per frame, packed into a pre-allocated storage
      buffer via float64 `deltaPosS` camera-relative coordinates) in a colour-only HDR pass
      (`colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }]`, no
      `depthStencilAttachment`) binding `ctx.depthView` as `texture_depth_2d` (avoiding WebGPU
      depth read/attachment conflicts and TBDR depth-tile reload overhead).
    - Fragment shader reconstructs camera-relative surface position from `ctx.depthView` +
      `frame.invViewProj`, transforms into decal local `(u, v, depth)` space, discards pixels
      outside `[-1, 1]^3`, samples surface normal/roughness from `ctx.targets?.views.normalRoughness`
      via `OCTAHEDRAL_WGSL` (falling back cleanly to depth-gradient normals when M1.5 prepass
      is inactive), fades smoothly on grazing normals (`dot(surfN, decalN) < 0.35`), modulates
      pigment coverage into rock crevices, applies `weathering` erosion noise, lights mineral
      pigments via `frame.sunDir` / `frame.sunColor` / `lightSampleAtVec4(...)`, and adds subtle
      low-light emissive glow for `'spore-ink'` inside dark caves.
    - Full GPU lifecycle safety: token-guarded `init()` with `try/catch` partial-allocation
      rollback, bind-group invalidation on `ctx.depthView` / `normalRoughness` resize, and
      idempotent `destroy()`.
  - Standalone `workbench.ts` for inspecting all 16 stamps, 6 pigments, weathering slider,
    curved-cliff projection, and dark-cave spore-ink glow in isolation.

### PR 3/3 — Private OPFS Persistence, Render Bridge, Dormant Stamp Kit UI, and `?flags=world-markings` (`packages/ui`, `apps/web`)

- `packages/ui/src/panels/world-markings/` (`panel.ts`, `markings.test.ts`,
  `markings.browser.test.ts`) + additive `WORLD_MARKINGS_EVENT` constant in
  `packages/ui/src/index.ts` (zero edits to `packages/ui/src/mount.ts` or `types.ts`):
  - Auto-discovered via `discoverPanels()`, completely dormant (`hidden`, zero DOM updates)
    unless `?flags=world-markings` activates it via `WORLD_MARKINGS_EVENT`.
  - Accessible `<dialog>` Stamp & Stencil Kit modal: 16-motif grid (grouped into Explorer
    Marks and Builders' Script Glyphs) + 6 mineral pigment swatches + size slider (`0.2..1.5 m`)
    + rotation buttons (`-45° / 0° / +45°`), **Stamp Surface** and **Erase Nearest** actions,
    WCAG 2.2 AA contrast (`>= 4.5:1`) using adaptive scrim tokens, `prefers-reduced-motion`
    compliance, and full keyboard navigation without pointer lock.
- `apps/web/src/world-markings/` (`store.ts`, `store.test.ts`, `render-bridge.ts`, `boot.ts`):
  - Private per-`RingKey` OPFS store (`arcward-world-markings/<hash>.json`) with debounced
    writes (`5 s` + `pagehide` flush) and automatic IndexedDB / memory fallback; never throws
    on quota/corrupt/unavailable storage and stays strictly private to single-player
    (`22-multiplayer.md`).
  - Zero-`@arcward/core` worker transport (`render-bridge.ts`): `world-markings.ts`'s
    `configure(boot)` wraps `boot.workers` (only when the flag is on) to transfer a dedicated
    `MessagePort` (`{ __arcwardWorldMarkingsPort: true, port }`) into `apps/web/src/workers/render.ts`,
    which forwards decal batches into `WorldMarkingsPass.setMarkings(...)` via `hooks.onPasses`
    (replaying the latest batch across device recovery or ring switches).
- `apps/web/src/flags/world-markings.ts` (+ `.test.ts` + `.browser.test.ts`):
  - Activated strictly behind `?flags=world-markings`; dynamically imports
    `apps/web/src/world-markings/boot.ts` so default pages pay zero bundle/CPU/GPU cost;
    wires hotkey `KeyX` (collision-free across the repo, strictly guarded against
    `dialog[open]`, typing targets, `repeat`, `ctrlKey`/`metaKey`/`altKey`/`shiftKey`, and
    `.aw-clean`) to toggle the Stamp & Stencil Kit modal.

## Steps

1. **PR 1/3 — Unit tests first (`packages/sim/src/markings/markings.test.ts`):**
   - Closed catalog validation (`isValidStampId`, `isValidPigmentId`, stable 0..15 atlas indices,
     rejection of arbitrary strings and prototype-pollution keys).
   - `sampleMarkingSurface` on flat terrain, steep cliffs, edited `VolumeStore` cave walls,
     water rejection, reach cap (`MAX_MARKING_REACH_M = 8`), unit orthonormal `(normal, tangent)`,
     and `sheltered` overhead rock detection.
   - `RingMarkingLog`: deterministic stamp/erase ops, `author: 'local'` tagging, bit-for-bit
     replay equivalence, protected-zone rejection (`25 m` around notable features & spawn
     anchor), per-2 km-cell cap (`32`), per-ring cap (`256`), cooldown enforcement, `s = 0`
     seam wraparound via `deltaPosS`, sheltered vs exposed weathering decay (`0..1`), and atomic
     `importSnapshot` corruption rejection.
   - CPU micro-benchmark (`markings` idle `< 0.005 ms`, active 256 markings `< 0.05 ms`, test
     guard at `10x` per `AGENTS.md` rule 9).
2. **PR 1/3 — Implement `packages/sim/src/markings/**` and additive `packages/sim/src/index.ts`:**
   - Implement `catalog.ts`, `types.ts`, `surface.ts`, `log.ts`, `state.ts`, `system.ts`.
   - Run `pnpm --filter @arcward/sim test`, `typecheck`, `lint`, and `node tools/check/src/cli.ts`.
3. **PR 2/3 — Render unit & WebGPU browser tests first (`packages/render/src/world-markings/*.test.ts`):**
   - `atlas.test.ts`: deterministic 512×512 `r8unorm` stamp atlas generation (`< 50 ms` Node
     guard, all 16 tiles non-empty and bounded within their cell margins, identical hashes across
     runs).
   - `pass.test.ts`: WGSL static lint compliance (`tools/check/src/wgsl.ts`), zero-draw fast
     path when `0` visible markings (`beginRenderPass` never called), `MAX_VISIBLE_DECALS = 64`
     culling/packing across the `s = 0` seam, OOM rollback on `init()`, and bind-group rebuild
     on `depthView` / `normalRoughness` resize.
   - `pass.browser.test.ts`: real WebGPU render verification on flat rock, angled cliff, dark
     cave `spore-ink` emissive brightness vs matte `ochre`, weathering attenuation, and
     grazing-angle rejection (`dot(surfN, decalN) < 0.35`).
4. **PR 2/3 — Implement `packages/render/src/world-markings/**` and additive `packages/render/src/index.ts`:**
   - Implement `types.ts`, `atlas.ts`, `decal.wgsl`, `pass.ts`, `workbench.ts`.
   - Run `pnpm --filter @arcward/render test`, `typecheck`, `lint`, and `node tools/check/src/cli.ts`.
5. **PR 3/3 — Persistence, UI panel, render bridge, and flag hook (`packages/ui`, `apps/web`):**
   - Implement `apps/web/src/world-markings/{store,render-bridge,boot}.ts` + unit tests
     covering OPFS/IDB/memory fallback, corrupt-record recovery, `pagehide` flush, and
     `MessagePort` relay + device-recovery replay.
   - Implement `packages/ui/src/panels/world-markings/` + unit/Chromium tests verifying dormancy
     when flag is off, WCAG 2.2 AA contrast (`>= 4.5:1`), keyboard-only modal flow, and
     `< 0.2 ms` DOM update cost.
   - Wire `apps/web/src/workers/render.ts` additive hook + `apps/web/src/flags/world-markings.ts`
     (`KeyX` guards, dynamic import, placement -> render -> OPFS reload round-trip).
   - Verify on Cloudflare preview URL with `?flags=world-markings` (and combined with
     `?flags=render-hifi,digging,world-markings`) and record measurements in the session log.

## Definition of done

- All Node and Chromium tests in `packages/sim/src/markings/**`,
  `packages/render/src/world-markings/**`, `packages/ui/src/panels/world-markings/**`,
  `apps/web/src/world-markings/**`, and `apps/web/src/flags/world-markings*.test.ts` pass,
  and full `pnpm check` passes.
- **Zero-moderation v1 guarantee (`22-multiplayer.md` MP2):** No free-text input or freehand
  arbitrary pixel/stroke upload exists anywhere in `WorldMarkingRecord`, `WorldMarkingOp`,
  `WorldMarkingSnapshot`, or UI controls; every marking uses closed `MarkingStampId` and
  `MarkingPigmentId` enums.
- **Deterministic op-log discipline (`22-multiplayer.md`):**
  - Every `WorldMarkingOp` carries `seq`, `author` (`'local'`), and `simTimeS` (zero
    `Date.now()` in `packages/sim/src/markings/**`).
  - Replaying `ops` on a fresh `RingMarkingLog` reproduces the exact marking state bit-for-bit.
  - Protected-zone exclusion (`25 m`) and per-2 km-cell density caps (`32`) prevent clutter on
    spawn vistas and landmarks.
- **Performance budgets (recorded in session log):**
  - `markings` sim system idle tick (flag off or 0 markings): `< 0.005 ms`, zero allocations.
  - `markings` sim system active tick (256 markings): `< 0.05 ms` (test guard `10x` per
    `AGENTS.md` rule 9).
  - `WorldMarkingsPass` GPU cost: `0.000 ms` when 0 markings visible; `<= 0.15 ms` on real
    Apple Metal 3 with 64 visible decals; procedural stamp atlas `<= 256 KB` VRAM and `< 4 ms`
    one-time `init()` build.
  - `world-markings` UI panel update cost: `< 0.2 ms`, zero layout shift (`CLS = 0`).
- **Accessibility (`docs/design/30-accessibility.md`):**
  - Stamp & Stencil `<dialog>` meets WCAG 2.2 AA contrast (`>= 4.5:1`), provides full keyboard
    navigation and `aria-label` descriptions for every stamp motif and mineral pigment swatch
    (never relying on colour alone), honors `prefers-reduced-motion`, and guards `KeyX` against
    open modals, editable targets, modifiers, repeat, and `.aw-clean`.
- Private OPFS persistence (with automatic IndexedDB / memory fallback) survives reload on the
  same ring without throwing on unavailable/corrupt storage and never leaks to shared worlds.
- Switched on behind `?flags=world-markings` via `apps/web/src/flags/world-markings.ts`,
  verified on the preview URL, leaving default pages untouched when the flag is absent.
- Zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/ui/src/mount.ts`,
  `packages/ui/src/types.ts`, `packages/render/src/frame/renderer.ts`, or
  `packages/render/src/worker.ts`; zero external image assets and zero manual Cloudflare secrets.

## Needs a real GPU

Before marking PR 2/3 or PR 3/3 ready without `needs-gpu-check`, verify on real hardware
(Apple Metal 3 Chrome / Chromium) and commit measurements + visual checks in the session log:

1. **GPU frame time (`gpu.world-markings`):**
   - `0.000 ms` (pass skipped, 0 render passes opened) when `?flags=world-markings` is on with
     `0` markings within `160 m`.
   - `<= 0.15 ms` p50 (`<= 0.25 ms` p95) at `1280×720` and `1920×1080` with `64` visible
     decals projected onto cliffs and cave walls alongside `?flags=render-hifi,digging`.
2. **Projected geometry & crevice fidelity:**
   - Stamps conform cleanly to steep rock cliffs, curved `DiggingPass` Naive Surface Nets cave
     walls (`order = 205`), and flat builder foundation slabs with zero z-fighting, zero box
     clipping artifacts, and clean grazing-angle fadeout.
3. **Lighting, spore-ink glow, and pipeline ordering:**
   - Mineral pigments (`ochre`, `chalk`, `charcoal`, `copper-oxide`, `iron-red`) darken
     naturally inside unlit caves and brighten under direct starlight; `'spore-ink'` emits a
     subtle bioluminescent glow in dark caves that feeds `post` HDR bloom without over-brightening
     at noon.
   - Markings placed near water reflect in `reflections` (`275`) and receive aerial perspective
     (`300`) and TAA (`800`) cleanly.
4. **Metal 3 shader validation:**
   - Zero WebGPU validation errors, zero `MTLCompiler` warnings/crashes, and zero console errors
     across both M1 (`normalRoughness` absent, depth-gradient normal fallback) and M1.5
     (`?flags=render-hifi`, octahedral `normalRoughness` path).

## Out of scope

- **Compact freehand polyline stroke art (`<= 24` strokes / `<= 1 KB` mural):** Deferred to a
  v2 follow-up task after Paul decides open moderation choice **MP2** (`docs/design/22-multiplayer.md`)
  and per-player hide/report flows exist.
- **Shared-world Durable Object sync (`/w/<ring>/...`), per-author moderation rollback UI,
  and "hide player's markings" controls:** Deferred to M3 multiplayer region servers
  (`22-multiplayer.md`), which will directly ingest this task's author-tagged `WorldMarkingOp`
  stream.
- **Builder-script decoding progression gating (`28-lore-and-discovery.md` LO3):** All 8
  builders' script glyphs are selectable in v1; wiring unlock gates to decoded lore vocabulary
  is a tiny follow-up once the lore decoding state lands.
- **Player-placed 3D signal cairns & phrase-wheel waypoints (`#171`):** Handled by
  `docs/tasks/sim-signal-cairns.md`.

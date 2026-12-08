---
id: worldgen-ecology-grid
title: "Coarse ring-wide fixed-point ecology grid, seasons, and migration kernel"
milestone: M3
wave: 10
package: packages/worldgen
owns:
  - packages/worldgen/src/ecology/**
  - packages/worldgen/src/index.ts   # additive export lines only
depends_on:
  - core-contracts
  - rng
  - detmath
  - ringspec
  - worldgen-terrain
  - worldgen-tree-of-life
critical_path: false
size: M
design:
  - 03-procedural-generation.md
  - 05-architecture.md
  - 08-performance-and-observability.md
  - 09-parallel-development.md
  - 12-living-world.md
---

## Goal

Provide the pure, deterministic, whole-ring coarse ecology simulation kernel behind
`?flags=ecology`, implementing accepted decisions
`2026-12-08-ecology-simulated-everywhere` (L3) and
`2026-12-08-seasons-and-migrations` from `docs/design/12-living-world.md`. Every cell on
a toroidally wrapped ring grid stores fixed-point integer species abundances and damage
(no individual plants or creatures), initialised from `worldgen-tree-of-life`'s fixed
species catalog and province assemblages and pre-run deterministically to a rough balance
so fresh `/r/` links always open identically. Stepped in integer arithmetic across
double-buffered column slices so worker execution never blocks a frame and stays
bit-for-bit identical across JavaScript engines and CPU architectures, driving seasonal
bloom/die-back, predator-prey dynamics, and cross-province migration without species
evolution.

Note on layer placement and contracts:
- `docs/design/12-living-world.md` sketches `sim/ecology/` for the runtime simulation
  driver. Placing the pure fixed-point grid kernel and binary codec in
  `packages/worldgen/src/ecology/**` (Layer 4) allows both Layer-4 placement queries and
  future Layer-5 `packages/sim/src/ecology/` frame-sliced scheduling (plus authoritative
  multiplayer stepping) to share one implementation without inverting package layers.
- No `@arcward/core` contract change is required here. Until an additive `contract` PR
  adds an explicit season field to `RingSpec`, `deriveSeasonCycle(spec)` generates a
  deterministic `SeasonCycle` from `spec.seed` and `spec.light` (accepting an optional
  `seasonOverride` for callers/tests).

## Consumes

- `RingKey`, `RingSpec`, `Seed`, `floorMod` from `@arcward/core` (never branches on open
  `ringClass` or `starClass` ids per decision `2026-12-08-open-ring-classes`).
- `clamp`, `dcos`, `dsin`, `dsqrt`, `smoothstep` from `@arcward/detmath` (only during
  grid initialisation and seasonal lookup-table evaluation — zero host `Math.sin` /
  `Math.cos` / `Math.pow` / `Math.sqrt` / `Math.random`, and pure integer arithmetic inside
  the hot step loop).
- `deriveSeed` from `@arcward/rng`.
- `ringKey` from `@arcward/ringspec`.
- From existing `packages/worldgen` exports:
  - `RingContext`, `ProvinceBlend`, `createProvinceBlend`, `sampleProvinceInto`
    (`packages/worldgen/src/context/ring-context.ts`).
  - `ClimateSample`, `createClimateSample`, `climateInto`
    (`packages/worldgen/src/climate/climate.ts` — reads `tempC`, `rainMm`, `wetness`).
  - `sampleCoarse` (`packages/worldgen/src/terrain/layers.ts`) compared against
    `ctx.waterLevelM` for coarse land/water fraction per cell.
- From `worldgen-tree-of-life` (`packages/worldgen/src/life/tree-of-life/`):
  - `EcologicalRole`, `Species`, `TreeOfLife`, `provinceAssemblage`.

## Produces

Under `packages/worldgen/src/ecology/` (re-exported additively from
`packages/worldgen/src/index.ts`):

- `ECOLOGY_FLAG = 'ecology'`: canonical feature flag string for downstream activation
  (existing M1 terrain, placement, and overview outputs remain untouched when absent).
- Constants:
  - `ECOLOGY_MAX_SPECIES = 32` (hard column cap matching design 12's ~30-species target;
    rings with more generated species select up to `ECOLOGY_MAX_SPECIES` stably across
    represented roles before building the food web).
  - `ECOLOGY_Q_MAX = 65_535` (Q0.16 unsigned fixed-point density stored in `Uint16Array`,
    where `0` is locally absent and `65_535` is full reference carrying density; unsigned
    products use `(Math.imul(a, b) >>> 0) >>> 16`, which cannot overflow `uint32` because
    `65_535 * 65_535 = 4,294,836,225 < 2^32`).
  - `ECOLOGY_DEFAULT_STEP_GAME_S = 60` (one game minute per grid tick, per design 12).
  - `ECOLOGY_DEFAULT_MAX_CELLS = 65_536` (default laptop-safe cell budget; callers may pass
    a higher `maxCells`, e.g. `163_840` for a full `~9,613 × 16` great ring at
    `100,000 km` cells, derived strictly from physical dimensions).
  - `ECOLOGY_DEFAULT_WARMUP_STEPS = 16`.
  - `ECOLOGY_CODEC_MAGIC` and `ECOLOGY_CODEC_VERSION = 1`.
- Grid sizing (`packages/worldgen/src/ecology/layout.ts`):
  - `EcologyGridLayout`: `{ cols, rows, cellSizeM, cellCount, speciesCount, circumferenceM, widthM }`.
  - `computeEcologyLayout(circumferenceM: number, widthM: number, speciesCount: number, opts?: EcologyLayoutOptions): EcologyGridLayout`:
    derives `cols >= 4` (around circumference `s`, toroidal wrap) and `rows >= 2` (across
    width `u`, reflective no-flux rim walls) continuously from `circumferenceM`, `widthM`,
    and `maxCells` (`cols * rows <= maxCells`, targeting square aspect ratios where
    `rows >= 2` permits). Rejects non-finite or `<= 0` dimensions and `speciesCount < 0`
    with `RangeError`.
    - Reference check (great ring `r ≈ 1.53e11 m`, `C ≈ 9.61e11 m`, `W = 1.6e9 m`, aspect
      `~600.8`): at `cellSizeM = 1e8 m` (`100,000 km`) with `maxCells = 163_840`,
      `cols = 9,613`, `rows = 16`, `cellCount = 153,808`, raw size per abundance buffer
      (`current` / `next` `Uint16Array`) is `153,808 × 30 × 2 B ≈ 9.23 MB` (matching design
      12's ~5M numbers order of magnitude); at `ECOLOGY_DEFAULT_MAX_CELLS = 65_536`,
      `cols × rows <= 65,536` keeps each abundance buffer under `4.2 MB` (`4.0 MiB`) for
      32 species (`8.0 MiB` double-buffered in worker RAM).
- Seasons (`packages/worldgen/src/ecology/season.ts`):
  - `SeasonCycle`: `{ kind: 'orbital' | 'squares' | 'artificial'; periodGameS: number; phaseOffsetQ16: number; tempAmplitudeC: number; wetnessAmplitudeQ16: number; insolationAmplitudeQ16: number }`.
  - `deriveSeasonCycle(spec: RingSpec): SeasonCycle`: derives seasonal length (spanning
    multiple game hours to a few game days per `2026-12-08-seasons-and-migrations`) and
    amplitude deterministically from `spec.seed` and `spec.light` (`orbital` tilt drives
    insolation/temperature swings; `squares` models slow plate duty-cycle shifts;
    `artificial` yields gentle periodic modulation scaled by `condition`).
  - `SeasonForcing`: `{ stepIndex: number; phaseQ16: number; tempDeltaC: number; wetnessScaleQ16: number; growthScaleQ16: number }`.
  - `evalSeasonForcing(cycle: Readonly<SeasonCycle>, stepIndex: number, stepGameS: number, out: SeasonForcing): SeasonForcing`.
- Food web & grid types (`packages/worldgen/src/ecology/food-web.ts`):
  - `EcologySpeciesEntry`: `{ speciesIndex, id, lineageIndex, habitat, role: EcologicalRole, growthRateQ16, mortalityRateQ16, migrationRateQ16, carryingScaleQ16, optimalTempC, tempToleranceC, optimalWetnessQ16 }`.
  - `FoodWebLink`: `{ consumerSlot: number; resourceSlot: number; intakeRateQ16: number; efficiencyQ16: number }` connecting roles per design 12 (`grazer`/`browser`/`pollinator` -> `producer`, `predator` -> `grazer`/`browser`/`pollinator`, `scavenger`/`decomposer` -> mortality pool, `filter-feeder` -> aquatic habitat suitability).
  - `buildFoodWeb(tree: TreeOfLife, opts?: { maxSpecies?: number }): EcologyFoodWeb`.
- Grid state, initialisation, stepping, and queries (`packages/worldgen/src/ecology/grid.ts`):
  - `EcologyGrid`: immutable `ringKey`, `seed`, `layout`, `season`, `stepGameS`, `foodWeb`,
    static per-cell habitat maps (`baseTempC: Int16Array` in tenths of °C,
    `baseWetnessQ16: Uint16Array`, `landMaskQ16: Uint16Array`,
    `suitabilityQ16: Uint16Array` indexed as `cell * speciesCount + slot`), mutable
    double-buffered abundance arrays (`current: Uint16Array`, `next: Uint16Array`, indexed as
    `cell * speciesCount + slot` for cache-local species iteration), mutable per-cell
    environmental damage (`damageQ16: Uint16Array`, `0` healthy .. `65_535` devastated,
    e.g. for future stalled shadow plates or fire), boolean `inStep` (set `true` by the
    first `stepEcologyCols` call for the pending tick and cleared to `false` by
    `commitEcologyStep`), immutable 64-bit `configHash: bigint` (or two `uint32` words)
    fingerprinting `ringKey`, `layout` (`cols`, `rows`, `speciesCount`), `stepGameS`,
    `season`, and `foodWeb` (ordered species ids, habitats, roles, rates, and links), and
    monotonic integer `stepIndex`.
  - `EcologyStepConfig`: optional integer rate multipliers (including zeroing biology
    rates for pure migration mass-conservation verification).
  - `createEcologyGrid(ctx: RingContext, tree: TreeOfLife, opts?: CreateEcologyGridOptions): EcologyGrid`:
    populates cell climate/province baselines with reused `ClimateSample` and
    `ProvinceBlend` scratch instances (using deterministic per-cell `provinceSeed`), maps
    `provinceAssemblage` initial densities into `current`, and runs `warmupSteps` (default
    `ECOLOGY_DEFAULT_WARMUP_STEPS`).
  - `stepEcologyCols(grid: EcologyGrid, startCol: number, colCount: number, config?: Readonly<EcologyStepConfig>): void`:
    reads strictly from `grid.current` and writes strictly into `grid.next` for half-open
    column span `[startCol, startCol + colCount)` (supporting frame-sliced worker stepping
    with zero allocations in the inner loop):
    1. Symmetric integer flux migration across the 4 orthogonal neighbours (`(col ± 1 + cols) % cols`
       wrapping seamlessly around `s`; clamped no-flux boundary at `row = 0` and
       `row = rows - 1` along rim walls), biased gently down suitability gradients toward
       favourable seasonal cells while clamping outgoing flux to at most the cell's own
       `current` population so populations stay strictly non-negative and pure diffusion
       conserves total integer mass exactly.
    2. Fixed-point logistic producer growth modulated by cell suitability, seasonal forcing,
       and `damageQ16`; fixed-point trophic consumption and conversion along `foodWeb.links`;
       background mortality and slow `damageQ16` recovery when non-zero; saturation clamp to
       `[0, ECOLOGY_Q_MAX]`.
  - `commitEcologyStep(grid: EcologyGrid): void`: swaps `grid.current` and `grid.next` and
    increments `grid.stepIndex` by `1`.
  - `stepEcologyGrid(grid: EcologyGrid, config?: Readonly<EcologyStepConfig>): void`:
    convenience helper executing `stepEcologyCols(grid, 0, grid.layout.cols, config)`
    followed by `commitEcologyStep(grid)`.
  - `applyCellDelta(grid: EcologyGrid, col: number, row: number, speciesSlot: number, deltaQ16: number): number`:
    **step-boundary-only mutation** — throws `Error` without mutating `grid` if called while
    `grid.inStep === true` (between the first `stepEcologyCols` slice and
    `commitEcologyStep`) so impulses can never be dropped or race with column-slice order.
    At step boundaries, wraps `col` modulo `cols`, clamps `row` to `[0, rows - 1]`, applies
    an integer delta (hunting, felling, repopulation) clamped to `[0, ECOLOGY_Q_MAX]`, and
    returns the new value. Throws `RangeError` for out-of-range `speciesSlot` or non-finite
    `deltaQ16`.
  - `setCellDamage(grid: EcologyGrid, col: number, row: number, damageQ16: number): void`:
    same step-boundary-only contract — throws `Error` without mutating `grid` when
    `grid.inStep === true`, otherwise wraps `col` modulo `cols`, clamps `row` to
    `[0, rows - 1]`, and clamps `damageQ16` to `[0, ECOLOGY_Q_MAX]`.
  - `sampleEcologyInto(grid: EcologyGrid, sNorm: number, uNorm: number, out: Float32Array): Float32Array`:
    allocation-free query normalizing `grid.current` densities to `[0, 1]` at `(sNorm, uNorm)`
    (wrapping `sNorm` via `floorMod`, clamping `uNorm` to `[-1, 1]`, optional nearest or
    bilinear option defaulting to bilinear across toroidal `s` and clamped `u`).
  - `totalSpeciesMass(grid: EcologyGrid, speciesSlot: number): bigint` (exact integer sum
    for tests and diagnostics).
- Deterministic binary persistence codec (`packages/worldgen/src/ecology/codec.ts`):
  - `computeEcologyConfigHash(grid: Pick<EcologyGrid, 'ringKey' | 'layout' | 'stepGameS' | 'season' | 'foodWeb'>): bigint`:
    deterministic fingerprint over `ringKey`, `layout` (`cols`, `rows`, `speciesCount`),
    `stepGameS`, all `SeasonCycle` fields, and `foodWeb` ordered species definitions and
    links.
  - `encodeEcologyState(grid: EcologyGrid): Uint8Array` and
    `decodeEcologyStateInto(bytes: Uint8Array, target: EcologyGrid): void`: little-endian
    versioned framing validating magic bytes, version, `cols`, `rows`, `speciesCount`, and
    the full immutable `configHash` (and rejecting `target.inStep === true`) before copying
    `stepIndex`, `current`, and `damageQ16` (rejecting truncated or mismatched payloads with
    an explicit `Error` without mutating `target`).
- Unit tests (`packages/worldgen/src/ecology/ecology.test.ts`).

## Steps

1. **Tests first** in `packages/worldgen/src/ecology/ecology.test.ts`:
   - Layout scaling & open ring classes: `computeEcologyLayout` satisfies `cols >= 4`,
     `rows >= 2`, `cols * rows <= maxCells`, scales smoothly with arbitrary physical
     dimensions without switching on `ringClass`, handles a great-ring `163,840`-cell
     configuration, and throws `RangeError` on invalid inputs.
   - Determinism & slice equivalence: `createEcologyGrid` + `N` calls to `stepEcologyGrid`
     produce byte-identical `current` buffers across repeated runs, and stepping `cols` in
     uneven batches via `stepEcologyCols` + `commitEcologyStep` matches a single full-ring
     `stepEcologyGrid` step bit-for-bit across the `s = 0` wrap seam.
   - Pure migration mass conservation & boundary conditions: with growth, intake, and
     mortality multipliers set to `0`, `totalSpeciesMass(grid, slot)` is **strictly equal**
     (`===`) before and after stepping for a spike placed on `col = 0` (verifying toroidal
     wrap to `col = cols - 1`) and a spike placed on `row = 0` / `row = rows - 1`
     (verifying zero leakage past rim walls).
   - Non-negativity, bounds, and trophic response: populations never drop below `0` or
     exceed `ECOLOGY_Q_MAX`; devastated `damageQ16 = ECOLOGY_Q_MAX` depresses producer
     biomass relative to undamaged twin cells; boosting a producer cell lifts dependent
     consumer biomass over subsequent steps while zeroing producers causes consumer decline.
   - Seasonal forcing & migration drift: distinct `SeasonCycle` parameters derive cleanly
     for `orbital`, `squares`, and `artificial` light schemes; shifting seasonal forcing
     across a half-cycle alters producer growth balance and moves consumer centroid toward
     higher-suitability neighbour cells; `tree.species` identity/count never mutates.
   - Impulse feedback, boundary guard & zero-alloc sampling: `applyCellDelta` and
     `setCellDamage` wrap `col` modulo `cols`, clamp `row` to `[0, rows - 1]`, and clamp
     the updated density / `damageQ16` to `[0, ECOLOGY_Q_MAX]`. `applyCellDelta` is
     reflected immediately in `sampleEcologyInto`, whereas `setCellDamage` updates
     `grid.damageQ16` immediately and affects sampled `grid.current` densities only after
     stepping. Both throw `Error` without mutating `grid` if invoked mid-step between
     `stepEcologyCols` and `commitEcologyStep` (`inStep === true`), ensuring
     boundary-applied mutations stay independent of slice count.
   - Codec round-trip & validation: `encodeEcologyState` -> `decodeEcologyStateInto`
     reproduces `stepIndex`, `current`, and `damageQ16` byte-for-byte; truncated bytes,
     bad magic/version, wrong dimensions, `target.inStep === true`, or mismatched
     `configHash` (same `ringKey` and dimensions, altered `season` override or species-slot
     ordering/rates) throw without mutating `target`.
   - Deterministic golden checksum fixture on a compact seeded ring (`stepIndex = 0` and
     `stepIndex = 24`).
   - Performance timing check on a full-size default grid (`ECOLOGY_DEFAULT_MAX_CELLS` on
     `great` preset, measuring median/p95 ms per whole-ring step; real budget `< 200 ms`
     from design 12, asserting `< 10 * 200 ms` in tests per `AGENTS.md` rule 9).
2. Implement `layout.ts`, `season.ts`, and `food-web.ts`.
3. Implement `grid.ts` (initialisation, integer `stepEcologyCols` with symmetric clamped
   flux, `commitEcologyStep`, impulse mutators, `sampleEcologyInto`).
4. Implement `codec.ts` and `index.ts`, then append additive exports to
   `packages/worldgen/src/index.ts`.
5. Run `node tools/check/src/cli.ts` (confirming layer-4 rules and zero banned `Math.*`
   calls), `pnpm --filter @arcward/worldgen typecheck`, `biome check`, and
   `pnpm --filter @arcward/worldgen test`. Record measured whole-ring step latency,
   memory footprint, and golden hashes in `docs/log/YYYY-MM-DD-worldgen-ecology-grid.md`.

## Definition of done

- All tests in `packages/worldgen/src/ecology/ecology.test.ts` pass, including exact
  column-slice equivalence across the `s = 0` wrap seam, exact integer mass conservation
  under pure migration, trophic coupling, seasonal response, codec corruption rejection,
  and deterministic golden hash stability.
- One whole-ring `stepEcologyGrid` at default laptop grid size (`ECOLOGY_DEFAULT_MAX_CELLS`)
  stays under `200 ms` median CPU time in Node (test assertion fails only at `10x` =
  `2,000 ms` per `AGENTS.md` rule 9), with measured median, p95, grid dimensions, and raw
  byte size recorded in the session log.
- Zero floating-point transcendentals or heap allocations inside `stepEcologyCols` and
  `sampleEcologyInto`; `node tools/check/src/cli.ts` reports zero determinism or layer
  violations.
- `pnpm check` passes cleanly and all existing `@arcward/worldgen` tests and goldens remain
  bit-for-bit unchanged.
- Note on skeleton flag: this task delivers a pure, deterministic Layer-4 worldgen library
  with no visible effect on its own (logged per `docs/tasks/README.md`). Default worldgen
  and runtime behaviour stay unchanged; wiring frame-sliced background stepping in
  `packages/sim/src/ecology/`, overview/arch overlay visualisation, and
  `apps/web/src/flags/ecology.ts` behind `?flags=ecology` are separate follow-up tasks.

## Out of scope

- Frame-sliced background worker scheduler, save-slot persistence wiring, and runtime clock
  binding (`packages/sim/src/ecology/`, follow-up Layer-5 M3 task).
- Multiplayer Durable Object authority and band-delta network messages (separate `contract`
  and server tasks under `docs/design/22-multiplayer.md`).
- Adding `RingSpec.season` to `@arcward/core` (separate additive `contract` PR; callers
  pass `seasonOverride` until landed).
- Coupling live cell density back into chunk `placePlants`, distant arch tint rendering,
  or `apps/web/src/flags/ecology.ts` visual HUD/overlay (follow-up integration task).
- Individual creature skeletons, IK animation, herds, flocks, and active agent overrides
  (`render/creatures/`, `sim/creatures/`, separate M3 tasks).
- Standalone browser visualiser workbench (`packages/worldgen/workbench/ecology.html`,
  follow-up task).
- Species evolution or runtime mutation of the ring's `TreeOfLife` (explicitly excluded by
  accepted decision `2026-12-08-seasons-and-migrations`).

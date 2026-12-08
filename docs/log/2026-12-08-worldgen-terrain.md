# 2026-12-08 worldgen-terrain (task `worldgen-terrain`, issue #34)

Tool: Antigravity (Gemini 4 Neon XHigh). Branch: `antigravity/worldgen-terrain-1`. Pull request #121.

## What I did

- `packages/worldgen/src/context/ring-context.ts`:
  - `ringContext(spec)`: derives all per-ring seeds via `@arcward/rng` (`deriveSeed`, `seed32`), resolves materials and province styles dynamically from `@arcward/content`, calibrates the builder sea-level threshold empirically on a deterministic 64 × 17 grid so ocean fraction matches `spec.oceanFraction`, and precomputes flat typed-array palette offset tables and analytical global elevation bounds (`minPossibleHeightM`, `maxPossibleHeightM`).
  - Uses only 3 distinct `seed32` values across all `fbm2`/`ridged2` calls (`builderSeed`, `fbmSeed`, `ridgedSeed`), staying inside `@arcward/noise`'s 4-slot octave-hash cache for zero cache thrashing.
  - Ring-wide jittered-grid province partition (`sampleProvinceInto`, `provinceBlendAt`) wrapping seamlessly in `s` with jitter in `[0.25, 0.75)` and `PROVINCE_BLEND_WIDTH = 0.18 < 1.25 - sqrt(2 * 0.75^2) = 0.18934`, proving the 3 × 3 neighbourhood search is mathematically exact and C1 continuous everywhere (including triple junctions and across `s = 0`). Single 32-bit `hash2` per cell supplies jitter X (10 bits), jitter Y (10 bits) and weighted style draw (12 bits), with squared-distance rejection so typically only 1–2 cells take `Math.sqrt` and style lookup.
- `packages/worldgen/src/terrain/layers.ts` & `tile.ts`:
  - Pure M1 layers using only exact IEEE 754 arithmetic and `@arcward/detmath` (`dcos`, `dsin`, `clamp`, `smoothstep`):
    1. Builder layout: 3-octave periodic `fbm2` + cosine axial banding, smooth centre-line symmetry (`sqrt(uNorm^2 + 0.0025)`) with seeded skew, calibrated to `spec.oceanFraction` (`SEA_LEVEL_M = 0`).
    2. Provinces: blended `heightAmplitudeM`, `ridgeWeight`, weighted smooth terracing (`terraceStepM` applied strictly to the octave-0 base so higher octaves add purely linearly), and per-material `paletteOffsets`.
    3. Rim spill mountains: smooth rise in `|uNorm| ∈ [0.78, 1]` up to ~2,000–3,200 m near `±W/2`.
    4. Local terrain: `LOCAL_CELL0_M = 4096 m`, `TERRAIN_OCTAVES = 12` (4,096 m down to 2 m), `LOCAL_GAIN = 0.54`, `octavesForLevel(level) = clamp(12 - level, 0, 12)`. Level 12 uses 0 local octaves (matching `sampleCoarse` directly); every transition `L -> L - 1` adds exactly one octave whose cell size is `2 * step` (avoiding gradient-noise integer-lattice zeros).
  - `heightAt(ctx, ts0, s, u)`, `materialAt(ctx, ts0, s, u)`, `sampleCoarse(ctx, sNorm, uNorm)` (with `sNorm ∈ [0, 1)` wrapping modulo 1 and `uNorm ∈ [-1, 1]` with `0` on the centre line, `±1` at rim walls `±W/2`, aligned with `@arcward/light`), and `generateTile(ctx, key)` producing 67 × 67 `Float32Array` heights (1-sample border for normals), 65 × 65 `Uint8Array` materials from central-difference slopes, and exact `minH`/`maxH`. Per-tile allocation is strictly limited to the result arrays and `TileData` object.
- `packages/worldgen/src/terrain/raycast.ts`:
  - `raycastGround(ctx, from, dir, maxDistM)`: analytical sky-skip down to `maxPossibleHeightM`, conservative Lipschitz stepping (`LIPSCHITZ_SLOPE = 12`), and 28-iteration bisection refinement; handles 2 m to 100 km rays and wraps cleanly across `s = 0`.
- `packages/worldgen/src/terrain/ground.ts`:
  - `groundFor(ctx): Ground`: `heightAt` and `sweepCapsule(from, to, radiusM, heightM)` with `from.h`/`to.h` as capsule foot height above datum, unit `hitNormal` in local `(s, u, h)` order (`[0, 0, 1]` on flat ground, `[0, ±1, 0]` at rim walls `±W/2`), clean upward jumping from ground contact, embedded recovery, and `deltaPosS`-safe wrapping across `s = 0`.
- `packages/worldgen/src/terrain/job.ts` & `packages/worldgen/src/worker.ts`:
  - `startWorldgenWorker(scope)` serving `GenJob`s over `@arcward/transport`'s `serveJobs<GenJob, GenResult>` and handling `setRing` broadcasts via `onMessage`, discovering `./**/job.ts` handlers at any depth via `import.meta.glob('./**/job.ts', { eager: true })` so `overview/job.ts` and `life/**/job.ts` register with no edits to `worker.ts`.
- Golden fingerprints (`packages/worldgen/golden/1-dev/terrain.json`):
  - Initial `1-dev` fingerprints for 20 tiles per preset across all 5 presets (`bishop`, `great`, `orbital`, `small`, `tuned` = 100 tiles) using `fingerprint64` from `@arcward/rng`, checked bit-for-bit in both Node and Chromium.
- Workbench (`packages/worldgen/workbench/terrain.html`):
  - Interactive 2D terrain workbench with ring preset selector, ring seed name, ocean fraction slider, LOD level slider (`L0..L12`), view modes (`Materials + hillshade`, `Elevation map`, `Province styles`, `Whole-ring overview`), 2 × 2 independently generated tile mosaic with toggleable seam lines, jump shortcuts (`ts = 0` wrap seam, rim mountains, centre line), and hover inspection readout. Visually verified via Vite + Playwright Chromium with zero console/page errors.
- Package setup additions (approved by coordinator, matching `sim-core` #96 and `noise` #92, with zero dependency or lockfile changes):
  - Added `packages/worldgen/vitest.config.ts` (`export default browserTest();`) to run Chromium browser tests (`*.browser.test.ts`).
  - Added `"golden:update"` script in `packages/worldgen/package.json` for `pnpm golden:update worldgen`.

## Tests

All 11 test files (28 tests) pass in Node and Chromium (`pnpm test worldgen` and `pnpm check`):

- `seam.test.ts` & `seam.browser.test.ts`: bit-for-bit (`Object.is`) edge and 3-column/3-row border agreement between adjacent tiles across all 5 presets and all 13 levels (`0..12`), including wrap seam `(tilesAround - 1)` vs `0`; exact material edge equality; coarse tile vs 4 children point-by-point and tile-mean agreement within `omittedOctaveBound` for every level `1..12`; bit-for-bit `Math.fround(heightAt)` vs level-0 tile samples; `sampleCoarse` wrapping and height agreement.
- `golden.test.ts` & `golden.browser.test.ts`: 100 golden tile fingerprints (20 per preset) match `golden/1-dev/terrain.json` identically in Node and Chromium. (Updated via `pnpm golden:update worldgen` after switching `calibrateSeaOffset` to deterministic stratified jitter to eliminate integer-lattice sampling bias at `builderPeriodS = 4096`.)
- `raycast.test.ts`: rays from 2 m to 100 km above ground (including grazing rays, narrow `< 0.25 m` crest chords, diagonal rays crossing `s = 0`, and 100 km rim rays) verified against an independent brute-force fine marcher, plus sky misses, underground starts, and degenerate inputs.
- `ground.test.ts`: `groundFor(ctx)` verified for flat/sloped landings, upward jump without sticking, wrapping sweeps across `s = 0`, rim wall clamping at `±W/2`, and stationary + upward embedded recovery.
- `ring-context.test.ts`: deterministic context creation, `oceanFraction` calibration (`0`, `0.5`, `1`, and `builderPeriodS = 4096`) checked on independent PRNG positions, province wrapping and C1 border continuity, invalid spec rejection.
- `worker.test.ts` & `worker.browser.test.ts`: glob handler discovery, duplicate rejection, and live Chromium dedicated Worker wired to `JobPool<GenJob, GenResult>` with `broadcast(setRing)`, LRU ring-cache recency refresh (`A -> B -> A -> C`), and bit-exact `genTile` transfer.
- `perf.browser.test.ts`: Chromium native-ESM timing test asserting at 10× budget (`< 40 ms` / `< 50 us`) per `AGENTS.md` rule 9 while printing actual measured ms/us (kept in Chromium rather than Node Vitest so Vite's Node SSR module-runner getters inside `@arcward/noise` do not inflate CI timings by ~10×).

## Review fixes (PR #121 Copilot round 1)

- `raycast.ts`: removed the `minStep` floor that could raise `dt` above `cPrev / maxClosingRate`; now strictly preserves the conservative Lipschitz step with explicit `HIT_EPS_M = 1e-4` near-surface convergence (+ grazing crest regression test).
- `worker.ts`: refreshed `ringOrder` on every `setRing` (true LRU) before evicting past `MAX_CACHED_RINGS = 2` so `A -> B -> A -> C` keeps `A` and `C` (+ worker regression test).
- `ring-context.ts`: switched `calibrateSeaOffset` to deterministic 16-bit stratified jitter so `builderPeriodS = 4096` never samples exclusively on integer noise lattice lines; regenerated `golden/1-dev/terrain.json` via `pnpm golden:update worldgen` and validated coverage on independent PRNG samples.
- `ground.ts`: resolved initial capsule penetration regardless of movement direction (`dot0`) before sweeping so upward sweeps from underground make clean progress out of penetration (+ regression test).
- `workbench/terrain.html`: used `Math.max(1, Math.ceil((spec.widthM * 0.5) / edge))` for `maxTu` so narrow rings at L12 (`small`: `halfW = 160 km < 262 km`) display rows `[-1, 0]` covering both halves of the ring.

## Measurements

Budgets from `packages/core/src/budgets.ts`: `tileGenMs = 4 ms`, `heightAtUs = 5 us`.

| Operation | Apple M4 Pro (Chromium ESM) | GitHub Actions 2-core VM (Chromium ESM, under parallel CI load) | Budget |
| --- | --- | --- | --- |
| `generateTile` L0 (`great`, 12 oct) | `1.59 ms` | `17.99 ms` | `4 ms` |
| `generateTile` L0 (`orbital`, 12 oct) | `1.39 ms` | `16.72 ms` | `4 ms` |
| `generateTile` L0 (`small`, 12 oct) | `1.73 ms` | `13.46 ms` | `4 ms` |
| `generateTile` L0 (`tuned`, 12 oct) | `1.33 ms` | `8.07 ms` | `4 ms` |
| `generateTile` L6 (6 oct, all presets) | `1.06 – 1.43 ms` | `6.79 – 14.53 ms` | `4 ms` |
| `heightAt` (full detail) | `0.420 us` | `4.728 us` | `5 us` |
| `sampleCoarse` | `0.171 us` | `1.293 us` | (overview `300 ms` / 524k ≈ `0.57 us` 1-thread) |

*Note: On the GitHub Actions CI run (`47983024387`), the initial Node Vitest SSR timing test measured `91.5 ms` for `generateTile` L0 solely because Vitest's Node SSR runner intercepts cross-module imports inside `@arcward/noise` (`fractal.ts` -> `hash.ts`); on the same CI VM at the same moment, native-ESM Chromium ran 5–10× faster (`8.07–17.99 ms`, passing `< 40 ms` cleanly). Timing assertions now run exclusively in Chromium (`perf.browser.test.ts`).*

## What I learned

- Visually inspecting the rendered workbench caught an important terrain-scale issue early: with `LOCAL_CELL0_M = 16,384 m` and `gain = 0.50`, typical walking slopes were only 2°–6° even in mountain provinces. Lowering `LOCAL_CELL0_M` to `4,096 m` (with 12 octaves down to 2 m and `gain = 0.54`, and level 12 using 0 local octaves to match `sampleCoarse` directly) produced crisp rocky ridges, coastal cliffs, and stepped canyons while avoiding gradient-noise integer-lattice aliasing at coarse levels and keeping `localPeriodS <= 2^31` even at maximum great-ring circumference.
- Reducing province cell hashing from 3 `hash2` calls + 9 `Math.sqrt` calls per sample to 1 `hash2` (bit-split into 10+10+12 bits) + squared-distance rejection cut `sampleCoarse` time by ~2× and shaved ~0.25 ms off every tile.

## Left unfinished

- Nothing for `worldgen-terrain`. Downstream tasks `worldgen-overview` (adds `src/overview/job.ts`), `worldgen-plants` (adds `src/life/placement/job.ts`), and `survey-pointer` can now build directly against `@arcward/worldgen`'s exports.

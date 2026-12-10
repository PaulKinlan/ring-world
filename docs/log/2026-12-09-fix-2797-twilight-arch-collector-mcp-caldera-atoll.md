# Fix `#2797`: TwilightArchPass perfkit/alloc hygiene, Collector MCP Option B routing & ringKey normalization, and Caldera/Atoll 3x3 periodic continuity

- **Agent:** `[antigravity gemini-pro-next]` (`ui-craft`)
- **Date:** 2026-12-09
- **Issue:** Closes `#2797` (remediating audit blockers from merged external PRs `#2726`, `#2734`, and `#2740`)
- **Branch:** `antigravity/fix-2797-twilight-arch-collector-mcp-caldera-atoll`

## What changed

### 1. `packages/render/src/twilight-arch/` (`#2726`)
- **`model.ts`:** Added mutable `result: TwilightArchPackResult` to `TwilightArchScratch` and populated it in-place via `writePackResult(...)`, eliminating all 9 per-frame `TwilightArchPackResult` object-literal heap allocations in `packTwilightArchInto`.
- **`pass.ts`:** Removed `lastEncodeCpuMs` and all 6 raw `performance.now()` calls from `encode()`.
- **`pass.test.ts`:** Added zero-allocation identity assertions (`expect(tw).toBe(scratch.result)` and `expect(zod).toBe(scratch.result)`).
- **`pass.browser.test.ts`:** Replaced manual `lastEncodeCpuMs` / `p50` loop with `@arcward/perfkit` `measureBudget(() => { rPerf.frame(); }, { rounds: 5, warmups: 2, pauseMs: 10 })`, asserting Rule-9 `10x` normalised cap (`< 5.0 ms` hardware / `< 50.0 ms` software, real budget `0.5 ms` / `5.0 ms`).

### 2. `apps/collector/src/mcp/` (`#2734`)
- **`navigation.ts`:**
  - Removed `detourOffWindowStrip` midpoint flip-flop teleport; when `avoidWindowStrips: true` on an Option B O'Neill cylinder with a land-strip origin, ground waypoints clamp strictly inside `origin`'s land strip `[minSafeAbsS, maxSafeAbsS]` and never teleport across a space-window void onto a far-side land strip.
  - Flagged `crossesWindowStrip = true`, `window_strip` warnings, and `recommendedMode = 'fly'` whenever origin starts on a window strip, any segment transitions across strips (`strip.stripIndex !== prevStripIndex || Math.abs(segDs) >= stripWidthM`), or a ground-clamped route targets a far-side strip (`Math.abs(targetStripOffset) >= 2`).
- **`profile.ts`:**
  - Normalized `preview_world_generator` `ringKey` via `normaliseRingName` from `@arcward/address` plus strict ASCII `^[a-z0-9][a-z0-9-]*$` (`<= 64` chars) slug enforcement, blocking traversal/empty slugs (`".."`, `"."`, `"..."`, `"---"`, `"!!!"`, `"../etc/passwd"`) and preview-vs-`launchUrl` seed drift (`"My.Ring_1"`).
  - Forced `bands` to `DEFAULT_RING_BANDS` (`1`) when `ends === 'rim'` so returned metadata matches the constructed `RingSpec`.
  - Emitted `cylinder=island-three` / `island-three-banded` in `launchUrl` when `ends === 'caps'`.
- **`mcp-v4.test.ts`:** Added regression tests for past-midpoint Option B detours (`3,300 -> 5,500 m`, zero teleport), cross-strip targets (`3,300 -> 7,300 m`), coarse-step strip jumps (`steps: 4`), window-strip origins (`4,480 -> 5,980 m`), and adversarial `preview_world_generator` seeds verified via `parseAddress(launchUrl)`.

### 3. `packages/worldgen/src/generators/` (`#2740`)
- **`volcanic-caldera-v1.ts` & `coral-atoll-v1.ts`:**
  - Replaced single-cell lookup with zero-allocation periodic `3x3` neighborhood evaluators (`evalCalderaCellsInto` / `evalAtollCellsInto`) using `floorMod(rawCx, cellsS)`, compact support (`dist < 0.65` / `dist < 0.56` with pre-trig bounding-box skips), and C1 probabilistic-union blending so heights stay strictly continuous across `s = 0 / C` and all integer cell borders.
  - Replaced internal vertical cliffs (hard `-4 m` crater-lake step in `volcanic-caldera-v1`, `macroFbm > 0.18 ? 48 : 0` seamount cliff and `outerDrop > 0.99` jump in `coral-atoll-v1`) with smooth C1 `smoothstep` blends.
  - Fixed coarse-LOD tile wrapping (`ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts`) so non-divisible cylinder circumferences (`islandThree` `tilesAround0 = 320` at `L7`, `step = 128`) never miswrap tile coordinates.
  - Wrapped `fromAbsS` via `floorMod` before computing `ts0` in `calderaGroundFor` and `atollGroundFor` to preserve Great Ring precision.
- **`caldera-atoll.test.ts`:** Added `1 m` cross-seam (`C - 1 m` / `0` / `1 m`), cross-cell-border (`k / cellsS ± 1 m`, `uNorm = ±1/3 ± 1 m`), and `islandThree` `L7` (`ts = 2`, `tilesAround0 = 320`) coarse-LOD seam regression tests.

## Measurements & Verification

- `pnpm exec biome check` on all touched files: **0 errors / 0 warnings**
- `tsc --noEmit`:
  - `packages/render`: **PASS**
  - `apps/collector`: **PASS**
  - `packages/worldgen`: **PASS**
- Vitest suites:
  - `@arcward/render` (`src/twilight-arch/`): **5/5 PASS** (`packTwilightArchInto` normalised `1508.1 ns/frame`)
  - `@arcward/collector` (`src/mcp/`): **3/3 files, 17/17 PASS** (including live workerd + D1 E2E and `#2797` regressions)
  - `@arcward/worldgen` (`src/generators/`): **7/7 files, 26/26 PASS**
    - `volcanic-caldera-v1` L0 tile: **`14.55 ms`** after runner factor `1.00` (real budget `20 ms`)
    - `coral-atoll-v1` L0 tile: **`8.03 ms`** after runner factor `1.00` (real budget `20 ms`)
- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/web run build`: **PASS** (`1.26 s`)

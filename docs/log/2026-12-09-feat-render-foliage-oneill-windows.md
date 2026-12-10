# 2026-12-09 — O'Neill Option B Window-Strip Exclusion in TreePass & GroundCoverPass

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-foliage-oneill-windows`
- **Scope (`11` files strictly inside `packages/render/src/trees/**`, `packages/render/src/groundcover/**`, and log; zero edits to `packages/core`, `terrain/`, `horizon-skirt/`, `water/`, or `pnpm-lock.yaml`):**
  - `packages/render/src/trees/residency.ts` & `packages/render/src/trees/pass.ts`:
    - Exported pure wrap-safe `isPlantSpanStrictlyInOneillWindow` & `isPlantSpanStrictlyInOneillLand` matching `windowBandPairCount(ring)` (`../sky/oneill.ts`).
    - In `selectPlantTilesInto` / `selectPlantTilesTs`, skips pure-window level-2 (`256 m`) plant tiles entirely on Option B banded cylinders (zero `genPlants` worker jobs, zero GPU slots), while keeping open rings & Option A (`bandPairs === 0`) 100% on the untouched WASM fast-path.
    - Extended `packPlantTile` / `packPlantTileTs` with an optional `PlantOneillWindowFilter`: pure-window tiles pack to `0` in O(1), pure-land tiles stay on `packPlantTileWasm`, and boundary-straddling tiles drop individual `p >= 0.5` tree instances before entering `packedPool` so BOTH main tree rendering AND CSM tree shadows (`shadow-cull.wgsl`) drop 100% of window-strip trees with zero WGSL/GPU overhead. Synced via zero-alloc `#oneillWindowFilter` in `TreePass.init()` and `TreePass.setRing()`.
  - `packages/render/src/groundcover/{cell.ts,scatter.wgsl,groundcover.wgsl,pass.ts}`:
    - Exported pure wrap-safe `isGroundCoverSpanStrictlyInOneillWindow`.
    - Added CPU fast-skip in `GroundCoverPass.#dispatchScatter` whenever the camera's `±maxRangeM` disc lies strictly inside an Option B window strip (`0` compute dispatches, `0` grass/rock/prepass draws).
    - Extended `GroundCoverParams` (`1,312 B -> 1,328 B`, `332` floats) with `oneillWindow = (bandPairs, bandPairs / C, camBandPhase, 0)` and rejected `params.oneillWindow.x > 0.5 && fract(params.oneillWindow.z + toRoot.x * params.oneillWindow.y) >= 0.5` in `scatter.wgsl` before any grass, shrub, reed, litter, pollen, rock, or pebble emission (uniform scalar zero-branch on open rings & Option A — bit-exact golden frame parity).
  - `packages/render/src/trees/residency.test.ts` & `packages/render/src/groundcover/{cell.test.ts,pass.test.ts,pass.browser.test.ts}` — Pinned Node + real Apple Metal 3 Chromium WebGPU tests.

## Verification

- `pnpm exec biome check packages/render/src/trees/ packages/render/src/groundcover/`: **PASS (`36` files, `0` issues)**
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: **PASS (`0` errors)**
- `node tools/check/src/cli.ts`: **PASS (`15/15`)**
- `@arcward/render` Node Vitest `src/trees/ src/groundcover/`: **11/11 files, 77/77 tests PASS (`1.76 s`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU `src/groundcover/pass.browser.test.ts`: **1/1 file, 11/11 tests PASS (`5.87 s`, golden frame `0` diff, `Island Three (Banded)` land half `> 200` lit vs window half exact `0` pixels + CPU `drawnCells === 0` skip inside window strip + Option A both halves `> 200` lit & `optAClumps > 1.5x bandedClumps`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU `src/trees/pass.browser.test.ts`: **1/1 file, 11/11 tests PASS (`1.16 s`, warm encode CPU max `0.120 ms` vs `3 ms` budget)**

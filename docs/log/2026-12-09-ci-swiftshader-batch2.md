# SwiftShader CI Acceleration Batch 2: `groundcover`, `clouds/noise`, `atmosphere`, `inscriptions`, `frame/renderer` (`Refs #2046, #2047`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`@render-post`)
- **Date:** 2026-12-09
- **Refs:** `#2046`, `#2047`, `#1496`, `#1519`

## Scope (5 Disjoint Test Files + Audit Log; 0 Overlap With Other Open PRs)
Zero edits to `.github/workflows/**`, `pass.ts`, `*.wgsl`, `packages/core`, `pnpm-lock.yaml`, `terrain/`, `trees/`, `clouds/pass.browser.test.ts`, `models/`, `world-markings/`, `building/`, `atmosphere-hifi/`, `resolve/`, or `waterfalls/`.

1. **`packages/render/src/groundcover/pass.browser.test.ts` (`24.19s` baseline SwiftShader CI):**
   - Reuses the already-initialized `bare` and `withCover` `Renderer` + `TerrainPass` instances in test 1 over a non-overlapping water tile neighborhood (`ts = 10..12`, `> 540 m` spinward), cutting test 1 from `4 -> 2` full WebGPU `Renderer` + shader pipeline boots while keeping every clump/rock/occlusion/speed-disable/pixel assertion intact.
   - Adopts `isSoftwareWebGpuAdapter(adapter)` (`../testing/software-adapter.ts`) in the procedural rock scattering test (`#1059`) so software rasterizers run `'low'` (`rockLowSlice` / smaller grid) while hardware Metal 3 GPUs still execute full `'high'` parity (`751` rocks verified) + early `bare`/`withRocks` disposal; tightens `waitFor` poll interval from `15 ms` to `5 ms`.
2. **`packages/render/src/clouds/noise.browser.test.ts` (`13.59s` baseline SwiftShader CI):**
   - Adopts `isSoftwareWebGpuAdapter(gpu.adapter)` so software rasterizers run `64^3` shape parity (`8x` fewer 3D compute voxels than `128^3`, still `>= workgroup 4 * maxPeriod 16`) plus full `32^3` detail and non-pow2 `12^3` parity, and `{ warmups: 0, rounds: 1 }` at `64^3` in `measureBudget` (`16x` fewer compute voxels on SwiftShader); hardware GPUs keep full `128^3` parity + `{ warmups: 1, rounds: 3 }` (`0.98 ms` wall on Metal 3).
3. **`packages/render/src/atmosphere/pass.browser.test.ts` (`10.59s` baseline SwiftShader CI):**
   - Shares one `SkyPass + FlatGroundTestPass + AtmospherePass` `Renderer` (`getSharedGroundAtmos`, torn down in `afterAll`) across the preset sweep (`4` separate `makeRenderer` boots -> `1`), plate/vacuum, and LUT-clamp/small-ring tests while keeping sky-only, `lutRebuilds`, and golden `TerrainPass` tests cleanly isolated.
   - Adopts `isSoftwareWebGpuAdapter(adapter)` in the `TerrainPass + AtmospherePass` golden/budget test (`warmups: 0, rounds: 1` after `2` warmups on software; full `{ warmups: 1, rounds: 3 }` on hardware); tightens `waitFor` poll from `10 ms` to `5 ms`.
4. **`packages/render/src/inscriptions/pass.browser.test.ts` (`10.47s` baseline SwiftShader CI):**
   - Adopts `tierForAdapter(adapter)` (`../testing/software-adapter.ts`) so software adapters run `320x180` / `640x360` (`4` frames, `tsWarmup=1`, `{ warmups: 0, rounds: 1 }` in `measureBudget`) while hardware GPUs execute full `1920x1080` + `2560x1440` (`24` frames, `tsWarmup=8`, `{ warmups: 1, rounds: 3 }`) Metal 3 timestamps (`0.0382 ms p50` `1080p`, `0.0612 ms p50` `1440p`).
5. **`packages/render/src/frame/renderer.browser.test.ts` (`10.30s` baseline SwiftShader CI):**
   - Adopts `isSoftwareWebGpuAdapter(adapter)` in `'keeps CPU time per frame small'` so software adapters run `4` warmup + `8` measured frames (`rounds: 1`) instead of `150` frames while hardware GPUs keep `30` warmup + `30` x `4` round frames; tightens `waitFor` poll from `10 ms` to `2 ms`.

## Verification After Final Test Edits
- **Apple Metal 3 (`chromium-isolated` across all 5 files):** **`5/5` files (`27/27` tests) PASS in `2.57s`** (`frame/renderer` `9/9` `369ms`, `groundcover` `8/8` `386ms` `rockCount=751`, `inscriptions` `2/2` `466ms` `1080p p50=0.0382 ms` / `1440p p50=0.0612 ms`, `clouds/noise` `1/1` `164ms` `128^3 0.98 ms`, `atmosphere` `7/7` `749ms` `golden 0.00% diff` `0.375 ms/frame`).
- **Node & Repo Checks (`node tools/check/src/cli.ts` PASS):** `biome check` (`5` files `38ms`, `0` issues), `@arcward/render` Node **`126/126` (`830/830`) PASS (`7.91s`)**, `turbo typecheck lint --affected` **`4/4` PASS** (`359 web` + `467 render`), `@arcward/web build` PASS (`1.24s`, `0` raw `performance.now()` in `*.test.ts`).

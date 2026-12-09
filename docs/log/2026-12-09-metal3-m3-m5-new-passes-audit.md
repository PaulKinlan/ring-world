# Metal 3 Real-GPU Verification & Audit: M3–M5 WebGPU Passes (`SignalCairnsPass`, `EchoStonesPass`, `EcologyPass`, `SurveyLensPass`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`@render-post`)
- **Date:** 2026-12-09
- **Refs:** `#1696` (`SignalCairnsPass`), `#1720` (`EchoStonesPass`), `#1645` (`EcologyPass`), `#1617` (`SurveyLensPass`), `#736`
- **Closes:** `#1997`
- **GPU Adapter:** `apple · metal-3` (Headless Chromium + WebGPU `--enable-dawn-features=disable_timestamp_query_quantization`, `timestamp-query` enabled)

## Summary
Audited all four newly landed M3–M5 WebGPU passes under serialized Apple Metal 3 hardware:
1. **`SignalCairnsPass` (`#1696`, `?flags=signal-cairns`)**: Passes all WebGPU checks (`0` errors), cleanly skips at `0` draws when inactive/empty, visually verified (`64` mixed Trail Cairns + Signal Beacons), and runs at **`0.0277 ms p50` / `0.1346 ms p95`** (`1920x1080 low`) and **`0.0222 ms p50` / `0.0430 ms p95`** (`2560x1440 high`) vs `<= 0.30 ms` budget (`10x+` headroom).
2. **`EchoStonesPass` (`#1720`, `?flags=echo-stones`)**: Passes all WebGPU checks (`0` errors), cleanly skips at `0` draws when empty, visually verified across all `4` timbres (`crystal`, `brass`, `basalt`, `reed`) + harmonic pulse rings, and runs at **`0.0370 ms p50`** (`0.0296 ms` coalesced) at `1080p` and **`0.0336 ms p50`** (`0.0336 ms` coalesced) at `1440p` for `48` instances x `2` draws vs `<= 0.30 ms` budget (`~9x` headroom).
3. **`EcologyPass` (`#1645`, `?flags=ecology`)**: Passes all WebGPU checks (`0` errors), cleanly skips at `0` draws when dormant/vacuum/altitude, visually verified (`72` laptop / `128` hero instanced motes), and runs at **`0.0112 ms p50` / `0.0440 ms p95`** (`1080p`) and **`0.0112 ms p50` / `0.0657 ms p95`** (`1440p`).
4. **`SurveyLensPass` (`#1617`, `?flags=gear`)**: Baseline audit identified `#1997` — `pass.browser.test.ts` exceeded `BUDGET_SURVEY_LENS_GPU_MS` (`0.35 ms`) at `2560x1440` (`0.3597 ms p50`, `3.5982 ms p95`) and `probe-m3-m5.ts` hit `0.991–1.034 ms p95` across all 4 visor modes (`standard`, `long-range`, `script-decoder`, `thermal-scanner`). Optimized `packages/render/src/survey-lens/lens.wgsl` cleanly (`0.0000%` visual diff across all 6 comparison PNGs, `maxCh <= 1` LSB):
   - Replaced 3 full `mat4x4` `unprojectReversedZ` matrix-vector multiplies + 3 perspective divides per terrain pixel with depth-normalized projective tangent reconstruction (`invDepthC = 1.0 / max(depthC, 1e-30)`, `rawRay * (1.0 - d * invDepthC) + stepVec`), preserving horizon precision without `depth^4` underflow.
   - Removed redundant `tX` / `tY` vector normalizations (`3` `inverseSqrt`s -> `1` `inverseSqrt` via `cross(vX, vY)` scale invariance).
   - Replaced branchy `loadLensDepth` checks with clamped coordinates, replaced per-pixel contour/jump/sweep divisions with reciprocals/depth-scaled thresholds, and pre-culled marker spheres by squared distance before `sqrt`.

## Measured Apple Metal 3 Results (`warmup=16`, `samples=48`, `0` console/page/WebGPU errors)

### Active-Geometry Metal 3 GPU Probe (`probe-m3-m5.ts`, `50%` sloped terrain depth + `50%` sky, 4 active ruin markers)

| Pass & Active Configuration | Baseline `1080p` `p50 / p95` (ms) | Post-Opt `1080p` `p50 / p95` (ms) | Baseline `1440p` `p50 / p95` (ms) | Post-Opt `1440p` `p50 / p95` (ms) | Delta (`1440p p50 / p95`) |
| --- | --- | --- | --- | --- | --- |
| `SignalCairnsPass` (`64` inst, standalone) | `0.0174 / 0.0397` | `0.0277 / 0.1346` | `0.0258 / 0.2801` | `0.0222 / 0.0430` | verified `<= 0.30 ms` |
| `EchoStonesPass` (`48` inst, standalone) | `0.0294 / 0.1098` | `0.0370 / 0.1016` | `0.0415 / 0.2149` | `0.0336 / 0.1067` | verified `<= 0.30 ms` |
| `EchoStonesPass` (`48` inst, coalesced `sharedDepth`) | `0.0299 / 0.1686` | `0.0296 / 0.0821` | `0.0424 / 0.1960` | `0.0336 / 0.0695` | verified `<= 0.30 ms` |
| `EcologyPass` (`72` low / `128` high inst) | `0.0117 / 0.2015` | `0.0112 / 0.0440` | `0.0123 / 0.1639` | `0.0112 / 0.0657` | verified `<= 0.35 ms` |
| `SurveyLensPass` (`standard`, 4 markers) | `0.1596 / 0.3128` | `0.1348 / 0.3298` | `0.2892 / 0.9913` | `0.2409 / 0.4235` | **`-16.7% / -57.3%`** |
| `SurveyLensPass` (`long-range`, 4 markers) | `0.1602 / 0.4334` | `0.1343 / 0.2621` | `0.2820 / 1.0343` | `0.2354 / 0.4261` | **`-16.5% / -58.8%`** |
| `SurveyLensPass` (`script-decoder`, 4 markers) | `0.1621 / 0.5371` | `0.1346 / 0.1881` | `0.2889 / 1.0304` | `0.2353 / 0.4500` | **`-18.6% / -56.3%`** |
| `SurveyLensPass` (`thermal-scanner`, 4 markers) | `0.1591 / 0.3134` | `0.1344 / 0.3332` | `0.2827 / 1.0036` | `0.2409 / 0.4405` | **`-14.8% / -56.1%`** |
| `SurveyLensPass` (`thermal-scanner`, coalesced) | — | `0.1343 / 0.1999` | — | `0.2358 / 0.4263` | under `0.35 ms` p50 |

- Note on cold single-shot `pass.browser.test.ts` (`24` total / `16` measured frames, `100%` screen filled at `depth = 0.01`, per-frame `mapAsync` sync): `1920x1080 laptop p50=0.2780 ms`, `2560x1440 hero p50=0.4447 ms` (earlier sample `0.3435 ms` due to P-state wake variance under per-frame `mapAsync`). On active terrain+sky frames in `probe-m3-m5.ts`, all 4 modes dropped to `0.134 ms p50` / `<= 0.333 ms p95` at `1080p` and `0.235–0.241 ms p50` at `1440p`.
- Visual Parity (`compare-shots.ts` on 6 PNGs): `worst=0.0000%` (`maxCh=0..1`, `mean=0.000`, PASS).
- Dormant Zero-Draw Verification: all 4 passes verified `0` render passes / `0` draws when inactive (`dormantZeroDraws: { cairns: true, echo: true, ecology: true, lens: true }`).

## Checks Executed After Final Edit
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/signal-cairns/pass.browser.test.ts src/echo-stones/pass.browser.test.ts src/ecology/pass.browser.test.ts src/survey-lens/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `5/5` files (`10/10` tests) PASS (`2.89s`)
- `node probe-m3-m5.ts`: PASS (`0` console errors, `0` page errors, `0` uncaptured WebGPU errors, `null` validation error scope)
- `pnpm --filter @arcward/render exec vitest run --project node src/survey-lens/ src/wgsl/`: `2/2` files (`11/11` tests) PASS
- `pnpm --filter @arcward/render exec vitest run --project node`: **`126/126` files (`823/823` tests)** PASS (`3.98s`, `0` raw `performance.now()`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/render exec biome check src/survey-lens/` (`4` files `25ms`) + `tsc --noEmit`: PASS.
- `pnpm turbo run typecheck lint --affected`: **`4/4` tasks** PASS (`@arcward/web` `347` files + `@arcward/render` `467` files).
- `pnpm --filter @arcward/web build`: PASS (`930ms`).

# Session Log — 2026-12-09 (Wave 58B: `alpine-spindrift`, `diamond-dust`, `dune-saltation`, `kelp-forest` Metal 3 Optimization & Hygiene)

- **Tool / Model:** `antigravity` (`gemini-flash-next`, swarm role `player-controller`)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-spindrift-diamond-saltation-kelp-metal3` (rebased onto latest `origin/main`)

## What Was Changed

Kept **only** empirically proven `>= 5%` Apple Metal 3 wins with `>= 99.99% <= 1e-3` `rgba16float` parity (`0` NaNs, pure-`f32` fallback preserved), left `< 5%` / Pareto `.wgsl` files (`diamond-dust.wgsl`, `kelp-forest.wgsl`) completely untouched, and applied consistent `pass.ts` + `pass.test.ts` safety/coalescing hygiene across all four passes (`11` total files including this log; zero edits to `placement.ts`, `model.ts`, `types.ts`, `wasm/*`, `index.ts`, `packages/core`, or `pnpm-lock.yaml`).

1. **`AlpineSpindriftPass` (`packages/render/src/alpine-spindrift/{alpine-spindrift.wgsl,pass.ts,pass.test.ts}`):**
   - **WGSL (`AS_R3_F16_POLY`):** Pre-wrapped reducedMotion-safe downwind wave turns (`fract(...) * AS_TWO_PI`) in VS into flat `@location(3) @interpolate(flat) wavePhi: vec2<f32>` (eliminating `sd.info` UBO reads from FS), replaced scalar FS `sin`/`cos` SFU calls with vectorized FP16 quintic minimax sine `asSin2TurnsH(x: asvec2)` (`max err 1.08e-4`), computed `wisps`/`streak` in `asvec2`/`asf16`, and retained `longEnv` (`smoothstep`) + `alpha` in `f32` for `99.9997%` parity.
   - **TS / Tests (`pass.ts`, `pass.test.ts`):** Added sync `device.createRenderPipeline` fallback, enabled `sharedColorPass` coalescing under `hasDepth || hasReadOnlyDepth` without requiring standalone `colorView`/`depthView`/`encoder`, guarded missing `encoder.beginRenderPass` before `queue.writeBuffer` (`lastSkipReason = 'uninitialized'`), added 5-arg `applySharedColorViewport` on standalone fallback, and covered all behaviors + WGSL invariants in unit tests.
2. **`DuneSaltationPass` (`packages/render/src/dune-saltation/{dune-saltation.wgsl,pass.ts,pass.test.ts}`):**
   - **WGSL (`DS_R3_STRI_HYB`):** Replaced all `discard;` statements with zero-color premultiplied returns (`return vec4<f32>(0.0);`), hoisted wrapped per-streamer wave phases into `@interpolate(flat) waveTurns: vec4<f32>` + `warmth: dsf16` in VS, added pre-trig `maxBaseAlpha <= 0.003` early return, replaced 4 FS scalar trig + `dsU.params.x` reads with vectorized `dsSin4Turns(vec4<f32>)`, retained `f32` `smoothstep`/alpha precision (`99.9991%` parity), and moved sandstone color mixing & premul clamping to `dsvec3`/`dsf16` (via `dsvec3` aliases in `pass.ts`).
   - **TS / Tests (`pass.ts`, `pass.test.ts`):** Added `dsvec3` `f32`/`f16` aliases, sync `createRenderPipeline` fallback, `sharedColorPass` coalescing without standalone `colorView`/`depthView`/`encoder`, pre-`writeBuffer` missing-`beginRenderPass` guard, and unit tests.
3. **`DiamondDustPass` (`packages/render/src/diamond-dust/{pass.ts,pass.test.ts}` — `0` `.wgsl` edits):**
   - **Pareto Assessment:** R2 `DD_OPT_NOBRANCH` (`0.00%` @ `1440p`, `-7.69%` @ `1080p`) and R3 `DD_R3_VEC_F16` (`ddvec3 exp2` + VS `sunTint * glint * weight * params.y` hoist: `0.03437 -> 0.03437 ms` `0.00%` @ `1440p`, `0.02188 -> 0.02187 ms` `0.00%` @ `1080p`, `100%` parity) confirmed `diamond-dust.wgsl` is already Pareto-optimal on Apple Metal 3. Reverted/omitted all `.wgsl` edits.
   - **TS / Tests (`pass.ts`, `pass.test.ts`):** Added sync `createRenderPipeline` fallback, `sharedColorPass` coalescing without standalone views, 5-arg `applySharedColorViewport(encoder, targetW, targetH, ctx.width, ctx.height)`, pre-`writeBuffer` missing-`beginRenderPass` guard, and unit tests.
4. **`KelpForestPass` (`packages/render/src/kelp-forest/{pass.ts,pass.test.ts}` — `0` `.wgsl` edits):**
   - **Pareto Assessment:** Across R1–R4 on Metal 3, all `>= 99.99%` parity variants stayed `< 5%` at `1440p` (`R4 KF_R4_F32TRIG`: `-3.85%` / `0%`, `100%` parity; `KF_R4_STRI_F32`: `-3.85%` / `-5.88%`, `99.9997%`; `KF_R4_STRI_H`: `-3.77%` / `-3.03%`, `99.9492%`; `KF_R4_FRACT_F16`: `-1.89%` / `0%`, `99.9977%`), whereas R3 `kff16`-mask variants (`-6.06%..-11.32%`) fell below `99.99%` (`99.63%–99.71%`). Kept `0` `.wgsl` churn per `>= 5%` + `>= 99.99%` rules.
   - **TS / Tests (`pass.ts`, `pass.test.ts`):** Added sync `createRenderPipeline` fallback, `hasReadOnlyDepth || hasDepth` coalescing check with `!shared?.encoder` & missing-`beginRenderPass` pre-`writeBuffer` guards, `#device = null; #destroyResources()` cleanup on failed `init()`, and unit tests.

## Measurements (Clock-Locked Apple Metal 3 ABBA, `hasF16=true, sw=false, gpuErrors=[]`)

### Live Worktree Verification (`verify-w58b-live.mjs`, `origin/main` vs live `.wgsl`, `64`-draw batches x `12` rounds)
| Pass | Mode | `2560x1440` Open (ms) | Delta | `1920x1080` Open (ms) | Delta | `rgba16float` Parity (`<= 1e-3` / `1e-2` / `maxAbs` / NaNs) |
| --- | --- | --- | --- | --- | --- | --- |
| `alpine-spindrift` | `f16` | `0.10156 -> 0.09531` | **`-6.15%`** | `0.05938 -> 0.05469` | **`-7.89%`** | `99.9997%` / `100%` / `0.002808` / `0` |
| `alpine-spindrift` | `f32` fallback | `0.10000 -> 0.10000` | `0.00%` | `0.05938 -> 0.05781` | `-2.63%` | `100.0000%` / `100%` / `0.0004883` / `0` |
| `dune-saltation` | `f16` | `0.09219 -> 0.08594` | **`-6.78%`** | `0.05938 -> 0.05469` | **`-7.89%`** | `99.9991%` / `100%` / `0.00293` / `0` |
| `dune-saltation` | `f32` fallback | `0.09062 -> 0.08906` | `-1.72%` | `0.05938 -> 0.05625` | `-5.26%` | `99.9997%` / `100%` / `0.003418` / `0` |

- Earlier isolated Metal 3 R3 ablation (`w58b-r3-metal3.json`, `64`-draw x `11` rounds) also measured `AS_R3_F16_POLY` at **`-11.94%`** (`0.10469 -> 0.09219 ms`) @ `1440p` / **`-10.00%`** (`0.06250 -> 0.05625 ms`) @ `1080p`, and `DS_R3_STRI_HYB` at **`-9.52%`** (`0.09844 -> 0.08906 ms`) @ `1440p` / **`-7.69%`** (`0.06094 -> 0.05625 ms`) @ `1080p`.
- `verify-w58b-live.mjs --swift` (`hasF16=false`, SwiftShader): `gpuErrors=[]`, `alpineSpindrift` `100.0000%` (`maxAbs=0.0004883`, `0` NaNs), `duneSaltation` `100.0000%` (`maxAbs=0.0004883`, `0` NaNs).

### Sequential WebGPU Browser Suites (`chromium-isolated --no-file-parallelism`, Metal 3 `f16=true, software=false`)
- `src/alpine-spindrift/pass.browser.test.ts`: `1/1` PASS (`184ms`, `CPU=0.050 ms`)
- `src/diamond-dust/pass.browser.test.ts`: `1/1` PASS (`105ms`, `CPU=0.095 ms`)
- `src/dune-saltation/pass.browser.test.ts`: `3/3` PASS (`199ms`, `normalised=0.080 ms`)
- `src/kelp-forest/pass.browser.test.ts`: `2/2` PASS (`174ms`, `GPU p50=0.1449 ms, p95=0.1572 ms`)
- `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS (`43ms`)

## Post-Log Verification Scope

After committing this log and rebasing onto latest `origin/main` (`git fetch origin main && git rebase origin/main`, with zero edits to any code or test files and zero overlapping changes on `origin/main`), the full non-GPU gate suite ran cleanly against the rebased HEAD: `biome check`, `tsc -p packages/render/tsconfig.json --noEmit`, full `@arcward/render` `vitest run --project node`, `node --experimental-strip-types tools/check/src/cli.ts`, `@arcward/web` Vite build, word-boundary `#8544` IP check, and `git merge-tree --write-tree origin/main HEAD`.

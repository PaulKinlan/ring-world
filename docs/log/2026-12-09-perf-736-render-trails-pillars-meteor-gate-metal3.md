# 2026-12-09: Wave 57B Apple Metal 3 Optimization & Hygiene — SkyTrails, MeteorShower, BuildersGate & SunPillars (`Refs #736, #2280`)

**Tool / Model:** `antigravity` (`gemini-flash-next`, `@player-controller`)
**Branch:** `antigravity/perf-736-render-trails-pillars-meteor-gate-metal3`
**Scope (`13` files):** Strictly `packages/render/src/{sky-trails,sun-pillars,meteor-shower,builders-gate}/{*.wgsl,pass.ts,pass.test.ts}` and this log (`0` edits to `placement.ts`, `model.ts`, `types.ts`, `index.ts`, `packages/core`, or `pnpm-lock.yaml`).

## Hardware & Benchmark Method

- **Target Hardware:** Apple Metal 3 GPU (`vendor: apple`, `arch: metal-3`, `hasF16: true`, Playwright `channel: 'chromium'`, serialized via `[gpu-lock]` FIFO).
- **Parity Reference:** `rgba16float` pixel-by-pixel comparison at `640x360` against exact `origin/main` WGSL baselines across both `f16` and pure-`f32` fallback paths (`0` NaNs, `>= 99.99% <= 1e-3`), plus `--swift` (`swiftshader`) pre-flight dry-runs (`gpuErrors: []`).
- **Timing Protocol:** ABBA interleaved rounds (`rounds=11`, `draws=64` coalesced in `sharedColorPass` & `draws=32` standalone at `2560x1440` and `1920x1080`) after warmup (`triv` empty-draw floor `4.69 us` coalesced / `31.25 us` standalone at `1440p`; `4.69 us` / `25.00 us` at `1080p`). Note on Metal 3 `batch=16` R1 clear+store standalone passes (~`75 us` floor) quantized timing at `6.25 us` ticks and hid fragment savings; R2 and final live verification measured both coalesced production draws (`64/RP`) and standalone passes (`32/RP`).

## Implemented Optimizations & Measured Results (`verify-w57b-live.mjs`)

### 1. `builders-gate` (`-58.82%` to `-74.07%`, `100.0000% <= 1e-3`)
- **WGSL (`builders-gate.wgsl`):**
  - Replaced the fullscreen 3-vertex triangle (`draw(3)`) with a zero-trig closed-form perspective cone AABB quad (`draw(6)`), back-cone frustum cull, and outward `1/16` dyadic grid snapping so interpolated `uv` avoids barycentric drift without reading `frame.viewport`.
  - Added `override BG_HW_DEPTH: bool = false;` to elide per-fragment `textureDimensions`/`textureLoad(depthTex)` during normal rendering (`jumpSmooth < 0.65`) when bound to hardware Early-Z.
- **Pass (`builders-gate/pass.ts`):**
  - Added sequential `#readOnlyHwDepthPipeline` (`BG_HW_DEPTH: 1`, `depthCompare: 'greater-equal'`) for `jumpSmooth < 0.65`, keeping `#readOnlyDepthPipeline` (`always`) for dilated jump frames (`jumpSmooth >= 0.65`).
  - Upgraded both shared and standalone `applySharedColorViewport` calls to the 5-arg signature (`targetW, targetH, ctx.width, ctx.height`).
  - Moved `!ctx?.view` guard ahead of reading `ctx.view.timeS`, added pre-`writeBuffer` checks for `beginRenderPass` on standalone draws, updated `draw(6, 1, 0, 0)`, and cleared `#readOnlyHwDepthPipeline` in `destroy()`.
- **Metal 3 ABBA & Parity:**
  - `2560x1440`: Coalesced Open `f16` `0.05625 -> 0.01719 ms` (**`-69.44%`**), Coalesced Open `f32` `0.04375 -> 0.01406 ms` (**`-67.86%`**), Standalone Open `0.07188 -> 0.02813 ms` (**`-60.87%`**), Coalesced Occ (`depth=0.25`) `0.04219 -> 0.01094 ms` (**`-74.07%`**).
  - `1920x1080`: Coalesced Open `f16` `0.02656 -> 0.01094 ms` (**`-58.82%`**), `f32` `0.02656 -> 0.00938 ms` (**`-64.71%`**), Coalesced Occ `0.025 -> 0.00937 ms` (**`-62.50%`**).
  - Parity (`640x360`, 6 scenarios `farOpen16`, `farOpen32`, `close16`, `oblique16`, `occ16`, `jumpSw16`): **`100.0000% <= 1e-3`**, `maxAbs <= 9.766e-4`, `0` NaNs.

### 2. `sun-pillars` (`-7.89%` to `-35.71%`, `100.0000% <= 1e-3`)
- **WGSL (`sun-pillars.wgsl`):**
  - Added `override SP_HW_DEPTH: bool = false;` (preserving exact `'let isOpenSky = sceneDepth <= 1e-6;'` and `'let minCos2 = select(0.1764, 0.7396, czaW <= 1e-4);'` invariants) and replaced all 7 `exp(...)` calls with `exp2(... * 1.44269504)`. Kept VS trig loop unchanged after isolated ablation showed `0.00%` delta (`0.09219 -> 0.09219 ms`).
- **Pass (`sun-pillars/pass.ts`):**
  - Compiled `#readOnlyHwDepthPipeline` (`SP_HW_DEPTH: 1`, `depthCompare: 'greater-equal'`) selected when `packed.subsunWeight <= 1e-4` (sky-only pillar + CZA), cleanly retaining `#readOnlyDepthPipeline` (`always`) when `subsunWeight > 1e-4` (allowing `sceneDepth <= 0.02` glint).
  - Added pre-`writeBuffer` standalone `beginRenderPass` guard and cleared `#readOnlyHwDepthPipeline` in `destroy()`.
- **Metal 3 ABBA & Parity:**
  - `2560x1440`: Coalesced Open `f16` `0.09375 -> 0.08281 ms` (**`-11.67%`**), `f32` `0.09219 -> 0.08125 ms` (**`-11.86%`**), Standalone Open `0.11875 -> 0.10938 ms` (**`-7.89%`**), Coalesced Occ `0.0875 -> 0.05625 ms` (**`-35.71%`**).
  - `1920x1080`: Coalesced Open `f16` `0.05625 -> 0.04844 ms` (**`-13.89%`**), `f32` `0.05469 -> 0.04844 ms` (**`-11.43%`**), Coalesced Occ `0.05156 -> 0.03437 ms` (**`-33.33%`**).
  - Parity (`640x360`, `parOpen16`, `parOpen32`, `parOcc16`, `parSubsunSw`): **`100.0000% <= 1e-3`**, `maxAbs <= 6.104e-5`, `0` NaNs.

### 3. `sky-trails` (`-17.65%` to `-25.00%`, `100.0000% <= 1e-3`)
- **WGSL (`trails.wgsl`) & Pass (`sky-trails/pass.ts`):**
  - Added `override ST_HW_DEPTH: bool = false;` gating VS `textureDimensions` and FS `textureLoad(depthTex)` checks, and specialized `sky-trails (ro-depth)` directly with `{ ST_HW_DEPTH: 1 }` and `depthCompare: 'greater-equal'`.
  - Rejected moving `crossProfile`/`axialFade` into `f16` after R2 ablation showed `96.3111% <= 1e-3` (`maxAbs 0.005859`), keeping exact `f32` math (`maxAbs = 0`).
  - Added `ctx?.ring ?? this.#ring`, `createRenderPipeline` sync fallback, and pre-`writeBuffer` standalone `beginRenderPass` guard.
- **Metal 3 ABBA & Parity:**
  - `2560x1440`: Coalesced Open `0.05781 -> 0.04375 ms` (**`-24.32%`**), Standalone Open `0.08125 -> 0.0625 ms` (**`-23.08%`**), Coalesced Occ `0.04375 -> 0.03281 ms` (**`-25.00%`**).
  - `1920x1080`: Coalesced Open `0.02656 -> 0.02188 ms` (**`-17.65%`**), Coalesced Occ `0.02656 -> 0.02031 ms` (**`-23.53%`**).
  - Parity (`640x360`, `parOpen`, `parOcc`): **`100.0000% <= 1e-3`**, `maxAbs = 0`, `0` NaNs.

### 4. `meteor-shower` (`-14.29%` to `-23.33%`, `100.0000% <= 1e-3`)
- **WGSL (`meteors.wgsl`) & Pass (`meteor-shower/pass.ts`):**
  - Added `override MS_HW_DEPTH: bool = false;` gating VS `textureDimensions` and FS `textureLoad(depthTex)` checks, and specialized `meteor-shower (ro-depth)` directly with `{ MS_HW_DEPTH: 1 }` and `depthCompare: 'greater-equal'`.
  - Rejected expanding `msf16` onto `coreProfile`/`tailFade`/`headGlow` after R2 ablation showed `98.9633% <= 1e-3`, keeping existing `msf16`/`msvec3` color precision + `f32` fallback (`maxAbs = 0`).
  - Added `createRenderPipeline` sync fallback and pre-`writeBuffer` standalone `beginRenderPass` guard.
- **Metal 3 ABBA & Parity:**
  - `2560x1440`: Coalesced Open `f16` & `f32` `0.06563 -> 0.05625 ms` (**`-14.29%`**), Standalone Open `0.09375 -> 0.07188 ms` (**`-23.33%`**), Coalesced Occ `0.0625 -> 0.05156 ms` (**`-17.50%`**).
  - `1920x1080`: Coalesced Open `f16` & `f32` `0.04062 -> 0.03437 ms` (**`-15.38%`**), Coalesced Occ `0.03906 -> 0.03281 ms` (**`-16.00%`**).
  - Parity (`640x360`, `parOpen16`, `parOpen32`, `parOcc16`): **`100.0000% <= 1e-3`**, `maxAbs = 0`, `0` NaNs.

## Verification

- `pnpm exec biome check --vcs-enabled=false packages/render/src/sky-trails packages/render/src/sun-pillars packages/render/src/meteor-shower packages/render/src/builders-gate`
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node` (full `@arcward/render` Node suite)
- Sequential `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism` on `src/sky-trails/pass.browser.test.ts` (`1/1`), `src/sun-pillars/pass.browser.test.ts` (`2/2`), `src/meteor-shower/pass.browser.test.ts` (`1/1`), `src/builders-gate/pass.browser.test.ts` (`1/1`), and `src/wgsl/wgsl-compile.browser.test.ts` (`1/1`) — `6/6` passed (`hasF16=true`, `sw=false`)
- `node --experimental-strip-types tools/check/src/cli.ts`
- `pnpm --filter @arcward/web run build`

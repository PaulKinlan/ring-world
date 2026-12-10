# Phase-4 Metal 3 Profiling & Optimization: `CraftGhostPass`, `CraftSlipstreamPass`, `ExplorerAvatarsPass`

- **Date:** 2026-12-09
- **Agent / Model:** `render-taa` (`antigravity gemini-flash-next`)
- **Branch:** `antigravity/perf-736-render-craft-ghost-slipstream-avatars-metal3` (off `origin/main` `0f6a7014`)
- **Refs:** `#736`, `#2280` (`#8980`)

## Summary

Profiled `CraftGhostPass` (`packages/render/src/craft-ghost/`), `CraftSlipstreamPass` (`packages/render/src/craft-slipstream/`), and `ExplorerAvatarsPass` (`packages/render/src/avatars/`) on Apple Metal 3 WebGPU (`hasF16: true`, `hasTs: true`, `gpuErrors: []`) using single-submit interleaved `[A, B, B, A] x 8` (`K = 16` draws/pass) ABBA harnesses paired with full-resolution `rgba16float` parity validation at both `2560x1440` and `1920x1080` across occluded terrain and open-sky scenes.

Key hardware findings:
1. **Vertex-stage `textureDimensions(depthTex, 0)` Metal 3 scheduling invariant:** Retaining `textureDimensions(depthTex, 0)` in `vs` (`GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT`) prevents a `+87%..+137%` Metal 3 vertex/fragment scheduling hazard across depthless and coalesced `readOnlyDepth` draws (`CraftGhostPass`, `CraftSlipstreamPass`, `ExplorerAvatarsPass`).
2. **Coalesced hardware reversed-Z Early-Z (`depthCompare: 'greater-equal'`):** Specializing `readOnlyDepthPipeline` with a WGSL `override` (`GG_HW_DEPTH`, `CS_HW_DEPTH`, `AV_HW_DEPTH` = `1`) strips per-pixel fragment `textureLoad(depthTex)` while preserving `depthless` (`override = 0`) for depthless coalesced and standalone passes (`depthReadOnly: true` standalone added `+10.5%..+25.8%` depth-load overhead).
3. **Pure-`f32` precision win (`shader-f16` rejected):** `f16` variants failed the `>= 99.99% <= 1e-3` parity bar (`99.87%` on `craft-ghost`, `84.1%..86.6%` on `craft-slipstream`, `88.0%..91.7%` on `avatars`, `maxAbs = 0.0156..0.0469`) due to HDR emissive scaling and steep Gaussian exponents, whereas pure-`f32` optimizations achieved `-22%..-83%` wins at `99.9999%..100.0000%` parity (`0` NaNs) across both `shader-f16` and `f32`-only adapters.
4. **Pass/viewport hygiene:** Upgraded `applySharedColorViewport` to the 5-argument HiFi dynamic-resolution form `(encoder, targetW, targetH, ctx.width, ctx.height)` on BOTH coalesced and standalone render passes across all three passes, gated `!ctx.colorView` strictly to standalone paths, added nested `rp?.end()` / attachment cleanup in `craft-ghost/pass.ts`, and checked `this.#initToken !== token` between async pipeline compilations.

## Changes

- **`packages/render/src/craft-ghost/{ghost.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`:**
  - Added `override GG_HW_DEPTH: bool = false;`, retained `textureDimensions(depthTex, 0)` guard in `vs` (`GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT` on binding `2`), applied `min(clip.z + 0.00015 * max(clip.w, 0.0), clip.w)` vertex bias when `GG_HW_DEPTH` is enabled, and gated fragment `textureLoad(depthTex)` behind `if (!GG_HW_DEPTH)`.
  - Compiled `depthless` (`GG_HW_DEPTH: 0`) and `readOnlyDepth` (`GG_HW_DEPTH: 1`, `depthCompare: 'greater-equal'`), enforced `!ctx.frameUniforms || !ctx.depthView` early guard, upgraded coalesced + standalone 5-arg `applySharedColorViewport`, and added nested `try/finally` view cleanup.
- **`packages/render/src/craft-slipstream/{slipstream.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`:**
  - Added `override CS_HW_DEPTH: bool = false;`, retained `textureDimensions(depthTex, 0)` in `vs`, gated fragment `textureLoad(depthTex)` behind `if (!CS_HW_DEPTH)`, and replaced smoothstep interval divisions (`0.08`, `0.75`) with reciprocals.
  - Compiled `depthless` (`CS_HW_DEPTH: 0`) and `readOnlyDepth` (`CS_HW_DEPTH: 1`, `depthCompare: 'greater-equal'`), moved `!ctx.colorView` to standalone fallback, and upgraded coalesced + standalone 5-arg `applySharedColorViewport`.
- **`packages/render/src/avatars/{avatars.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`:**
  - Added `override AV_HW_DEPTH: bool = false;`, retained `textureDimensions(depthTex, 0)` in `vs`, hoisted `phase`, `breathe`, and `isAnimAgent` to `vs` with `@interpolate(flat)` varyings, eliminated all `4` `discard;` statements in favor of `return vec4<f32>(0.0);`, checked `dot(p, p) > 1.1664` before `if (!AV_HW_DEPTH)` depth fetches (avoiding `sqrt` in Modes 0–2), and replaced `exp()` calls with `exp2(... * LOG2E)`.
  - Compiled `depthless` (`AV_HW_DEPTH: 0`) and `readOnlyDepth` (`AV_HW_DEPTH: 1`, `depthCompare: 'greater-equal'`), moved `!ctx.colorView` to standalone fallback, and upgraded coalesced + standalone 5-arg `applySharedColorViewport`.

## Metal 3 Measurements (`[A, B, B, A] x 8`, `K = 16`, `errs: []`)

### `CraftGhostPass` (`xray-cg-r5.mjs`, `33` instances)

| Scene | Variant | p10 Base -> Opt (ms) | p10 Delta | p50 Delta | Paired Med | Parity `<= 1e-3` | Max Abs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `1440p close20m` (`45,113` lit px) | `hwDepth_vsDim` (`GG_HW_DEPTH=1`) | `0.9765 -> 0.1634` | **`-83.26%`** | `-84.33%` | `-83.24%` | `100.0000%` (`0`) | `0.000000` |
| `1440p close20m` | `vsDim_noHw` (`GG_HW_DEPTH=0`) | `1.0148 -> 0.5874` | **`-42.12%`** | `-57.26%` | `-57.85%` | `100.0000%` (`0`) | `0.000000` |
| `1440p mid55m` (`4,720` lit px) | `hwDepth_vsDim` (`GG_HW_DEPTH=1`) | `0.3541 -> 0.2573` | **`-27.33%`** | `-52.66%` | `-52.09%` | `100.0000%` (`0`) | `0.000000` |
| `1440p mid55m` | `vsDim_noHw` (`GG_HW_DEPTH=0`) | `0.3387 -> 0.2371` | **`-29.99%`** | `-55.16%` | `-55.21%` | `100.0000%` (`0`) | `0.000000` |
| `1080p close20m` (`88,973` lit px) | `hwDepth_vsDim` (`GG_HW_DEPTH=1`) | `0.5115 -> 0.1584` | **`-69.04%`** | `-79.30%` | `-78.22%` | `100.0000%` (`0`) | `0.000000` |
| `1080p close20m` | `vsDim_noHw` (`GG_HW_DEPTH=0`) | `0.8934 -> 0.3737` | **`-58.17%`** | `-56.65%` | `-58.05%` | `100.0000%` (`0`) | `0.000000` |
| `1080p mid55m` (`8,727` lit px) | `hwDepth_vsDim` (`GG_HW_DEPTH=1`) | `0.0677 -> 0.0528` | **`-21.98%`** | `-49.35%` | `-49.10%` | `100.0000%` (`0`) | `0.000000` |
| `1080p mid55m` | `vsDim_noHw` (`GG_HW_DEPTH=0`) | `0.0492 -> 0.0352` | **`-28.41%`** | `-49.42%` | `-49.75%` | `100.0000%` (`0`) | `0.000000` |

### `CraftSlipstreamPass` (`xray-cgs-r4.mjs`, `48` instances)

| Scene | Variant | p10 Base -> Opt (ms) | p10 Delta | p50 Delta | Paired Med | Parity `<= 1e-3` | Max Abs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `1440p occ` (`844,164` lit px) | `hwDepth_opt` (`CS_HW_DEPTH=1`) | `1.4199 -> 0.9318` | **`-34.38%`** | `-34.20%` | `-34.26%` | `100.0000%` (`0`) | `0.000000` |
| `1440p sky` (`1,037,111` lit px) | `hwDepth_opt` (`CS_HW_DEPTH=1`) | `1.5292 -> 1.0920` | **`-28.59%`** | `-29.18%` | `-28.79%` | `100.0000%` (`0`) | `0.000000` |
| `1080p occ` (`583,375` lit px) | `hwDepth_opt` (`CS_HW_DEPTH=1`) | `0.9267 -> 0.6290` | **`-32.13%`** | `-28.65%` | `-28.74%` | `100.0000%` (`0`) | `0.000000` |
| `1080p sky` (`583,375` lit px) | `hwDepth_opt` (`CS_HW_DEPTH=1`) | `0.8880 -> 0.6266` | **`-29.43%`** | `-29.17%` | `-28.66%` | `100.0000%` (`0`) | `0.000000` |

### `ExplorerAvatarsPass` (`xray-cgs-r4.mjs`, `64` avatars / `96` instances)

| Scene | Variant | p10 Base -> Opt (ms) | p10 Delta | p50 Delta | Paired Med | Parity `<= 1e-3` | Max Abs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `1440p occ` (`1,443,446` lit px) | `hwDepth_opt2` (`AV_HW_DEPTH=1`) | `2.0563 -> 1.1139` | **`-45.83%`** | `-45.70%` | `-45.53%` | `99.9999%` (`5`) | `0.005379` |
| `1440p occ` | `opt_radBefore` (`AV_HW_DEPTH=0`) | `2.0543 -> 1.6117` | **`-21.54%`** | `-21.51%` | `-21.45%` | `99.9999%` (`5`) | `0.005379` |
| `1440p sky` (`2,212,606` lit px) | `hwDepth_opt2` (`AV_HW_DEPTH=1`) | `2.1623 -> 1.5827` | **`-26.81%`** | `-26.91%` | `-26.91%` | `99.9999%` (`5`) | `0.005379` |
| `1440p sky` | `opt_radBefore` (`AV_HW_DEPTH=0`) | `2.1643 -> 1.9251` | **`-11.05%`** | `-10.86%` | `-10.93%` | `99.9999%` (`5`) | `0.005379` |
| `1080p occ` (`1,069,840` lit px) | `hwDepth_opt2` (`AV_HW_DEPTH=1`) | `1.2152 -> 0.8460` | **`-30.38%`** | `-30.61%` | `-30.60%` | `100.0000%` (`0`) | `0.000977` |
| `1080p occ` | `opt_radBefore` (`AV_HW_DEPTH=0`) | `1.2194 -> 1.0615` | **`-12.95%`** | `-13.30%` | `-13.12%` | `100.0000%` (`0`) | `0.000977` |
| `1080p sky` (`1,244,662` lit px) | `hwDepth_opt2` (`AV_HW_DEPTH=1`) | `1.2481 -> 0.9187` | **`-26.39%`** | `-26.64%` | `-26.64%` | `100.0000%` (`0`) | `0.000977` |
| `1080p sky` | `opt_radBefore` (`AV_HW_DEPTH=0`) | `1.2381 -> 1.1173` | **`-9.76%`** | `-9.82%` | `-9.82%` | `100.0000%` (`0`) | `0.000977` |

## Verification

- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/craft-ghost/pass.browser.test.ts src/craft-slipstream/pass.browser.test.ts src/avatars/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` (Chromium Metal 3 on identical code tree before adding this log): `4/4` files, `4/4` tests passed in `2.27s`.
- `./node_modules/.bin/biome check packages/render/src/craft-ghost packages/render/src/craft-slipstream packages/render/src/avatars docs/log/2026-12-09-perf-736-render-craft-ghost-slipstream-avatars-metal3.md`: passed (`0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit`: passed (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/craft-ghost/pass.test.ts src/craft-slipstream/pass.test.ts src/avatars/pass.test.ts`: `3/3` files, `13/13` tests passed.
- `node tools/check/src/cli.ts`: `17/17` repo checks passed (including `pr-quality-guards`).
- `pnpm --filter @arcward/tool-check test`: `10/10` files, `68/68` tests passed.
- `pnpm --filter @arcward/web build`: `1,869` modules built cleanly.
- `#8544` IP grep across all 13 changed files: `0` external IP hits.

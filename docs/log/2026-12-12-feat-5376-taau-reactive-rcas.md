# Session log — TAAU reactive mask & fused 5-tap RCAS sharpening (`#5376`, `#5374`, Prototype #3A `T5`)

- **Date:** 2026-12-12
- **Agent:** Antigravity (`render-post`)
- **Branch:** `antigravity/feat-5376-taau-reactive-rcas`

## What was implemented

1. **Optional `r8unorm` reactive mask input (`packages/render/src/resolve/**`):**
   - Added [`packages/render/src/resolve/reactive.ts`](../../packages/render/src/resolve/reactive.ts) (`createReactiveMaskTarget` for reusable `1 B/px` `r8unorm` target lifecycle, `computeReactiveBlend`, and WGSL module builders extracted cleanly to keep `resolve/pass.ts` below its god-file cap).
   - Bound `@group(0) @binding(11) var reactiveTex: texture_2d<f32>;` across `resolve.wgsl` and `resolve-compute.wgsl` (with zero-overhead `1x1` default fallback when omitted).
   - In `resolvePrepare`/`resolveFinish` (`resolve.wgsl`), when `reactive > 0.001`:
     - Attenuates accumulated history weight and variance-clamp half-width by `1.0 - 0.65 * reactive` (`DEFAULT_REACTIVE_CLAMP_SHRINK = 0.65`).
     - Enforces minimum current-frame blend `alpha = max(alpha, 0.85 * reactive)` (`DEFAULT_REACTIVE_ALPHA_BOOST = 0.85`).
     - Zero-reactive pixels (`reactive <= 0.001`) execute identical math with zero regression on existing baselines.
   - Added `ResolvePass.setReactiveMaskView(view | null)` and optional `(ctx as { reactiveView?: GPUTextureView }).reactiveView` support in [`packages/render/src/resolve/pass.ts`](../../packages/render/src/resolve/pass.ts) (`1,399` lines `<= 1,426` cap).

2. **Fused 5-tap Karis-normalized RCAS sharpening (`packages/render/src/post/**`):**
   - Added [`packages/render/src/post/rcas.ts`](../../packages/render/src/post/rcas.ts) (`RCAS_LOBE_LIMIT = 0.1875`, Karis forward/inverse tone helpers, CPU reference `applyRcasSample5Tap`).
   - Added `applyRcasHdr` in [`packages/render/src/post/tonemap.wgsl`](../../packages/render/src/post/tonemap.wgsl) pre-ACES inside `fsTonemap`, gated by uniform branch `if (rcasSharp > 0.0)` reading `params.reserved.z` (slot `30`, default `0.0` bypass).
   - Exposed `PostPassOptions.rcasSharpness`, `StandalonePostOptions.rcasSharpness`, `PostPass.rcasSharpness`, `PostPass.setRcasSharpness(v)` in [`packages/render/src/post/pass.ts`](../../packages/render/src/post/pass.ts) (`726` lines `<= 734` cap) and `PackTonemapInputs.rcasSharpness` in [`packages/render/src/post/tonemap.ts`](../../packages/render/src/post/tonemap.ts) (`922` lines `<= 926` cap).

3. **Tests:**
   - Node unit tests: [`packages/render/src/resolve/reactive.test.ts`](../../packages/render/src/resolve/reactive.test.ts), [`packages/render/src/post/rcas.test.ts`](../../packages/render/src/post/rcas.test.ts).
   - Real WebGPU browser runtime tests: [`packages/render/src/resolve/reactive.browser.test.ts`](../../packages/render/src/resolve/reactive.browser.test.ts).

## Verification & measurements

- `pnpm exec biome check packages/render/src/resolve/ packages/render/src/post/`: **PASS** (`35` files).
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS** (`0` errors).
- `node --experimental-strip-types tools/check/src/cli.ts`: **PASS** (`21/21` repo checks).
- `pnpm --filter @arcward/render exec vitest run --project node src/resolve/ src/post/`: **PASS** (`13/13` files, `140/140` tests).
- `TURBO_FORCE=true pnpm check --strict --browser=none`: pending run on synced commit before Draft PR.
- Real Metal 3 GPU check (`src/resolve/reactive.browser.test.ts` & full strict `pnpm check`): queued behind `[chromium-slot]`.

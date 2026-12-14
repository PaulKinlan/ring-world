# 2026-12-10 — Cohesive Core Living-Ring Render Polish: `fauna/` + `ecology/`

- **Agent / tool:** Antigravity (`bank-lip`, previous model)
- **Branch:** `antigravity/feat-render-fauna-ecology-polish`
- **Scope:** `packages/render/src/fauna/{fauna.wgsl,types.ts,pass.ts,pass.test.ts}`, `packages/render/src/ecology/{ecology.wgsl,types.ts,pass.ts,pass.test.ts}`

## What changed

1. **`packages/render/src/fauna/{fauna.wgsl,types.ts,pass.ts,pass.test.ts}`:**
   - **Headless WebGPU bitflags & `shader-f16 -> f32` fallback (`pass.ts`):** replaced all 7 bare `GPUShaderStage` and `GPUBufferUsage` globals with call-time spec numeric bitflag fallbacks; added `#initToken`-guarded `shader-f16 -> f32` compile fallback (`usingF16 = false`).
   - **Zero-byte steady-state upload dedup & `reducedMotion` freeze (`pass.ts`, `types.ts`):** froze `animTime = 0` under `reducedMotion` (with `floorMod(timeS, 1024)` otherwise), added zero-alloc bit-exact `Uint32Array` `#instanceBuffer` deduplication, and exposed `stats.lastUploadedBytes` (`80 -> 0` steady state, reset in `init()`/`encode()`/`destroy()`).
   - **Metal-3 fast-math ordered WGSL guards (`fauna.wgsl`):** zero-initialized `VOut` before vertex cull with ordered `distFade` finite guard; clamped `baseAspect.rgb`, `accentPlan.rgb`, `bioEmit`, `sunDir.w`, and `sunColor.rgb` before `f16` casts; upgraded final HDR cap to Metal-3 ordered `[0, 1e20]` + `> 1e20 -> 3.0` + hue-preserving `3.0 / max(peak, 1e-6)` (zero self-equality checks).
2. **`packages/render/src/ecology/{ecology.wgsl,types.ts,pass.ts,pass.test.ts}`:**
   - **Overflow-safe Option B wrapping & trimmed generator normalization (`types.ts`):** exported `wrapEcologyAbsS(pos, circ)` (`TILE_BASE_M`, finite at `ts0 = 5 * 2 ** 1018`) wired into `isEcologyOnOneillWindow`, and normalized trimmed lowercase `'oneill-banded-v1'` in `ecologyOneillBandPairCount`.
   - **`shader-f16 -> f32` fallback, encoder-less coalescing & uniform dedup (`pass.ts`):** added `#initToken`-guarded `shader-f16 -> f32` fallback; moved `ctx.encoder` check inside `canStandalone` so encoder-less `sharedColorPass` coalescing succeeds; froze `lightAtInto` time under `reducedMotion`; added zero-alloc bit-exact `Uint32Array` uniform upload dedup exposing `lastUploadedBytes` (`128 -> 0` steady state).
   - **Metal-3 fast-math ordered WGSL guards (`ecology.wgsl`):** upgraded `gain` vertex cull and `r2` disc test to ordered comparisons, clamped `in.color` before `ecovec3` (`f16`) cast, and upgraded `ecoClampHdr` to `f32` ordered `[0, 1e20]` + `> 1e20 -> cap` + hue-preserving scale (zero self-equality checks).

## Verification

- `./node_modules/.bin/biome check packages/render/src/fauna/ packages/render/src/ecology/`: **17 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/fauna/ src/ecology/ src/frame/passes.test.ts`): **6/6 files, 31/31 PASS** (fauna WASM pack `0.0549 ms`, ecology CPU `0.0215 ms`)
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/fauna/pass.browser.test.ts src/ecology/pass.browser.test.ts`): **2/2 files, 5/5 PASS (`2.32 s`, `f16=true`, ecology `0.075 ms`, fauna `1080p p50=0.1954 ms` / `1440p p50=0.2750 ms`, `0` GPU validation errors)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,185` modules, `1.18 s`)**

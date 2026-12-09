# 2026-12-09 — Fix `render/{ambient,shader-debug,debug,scene-copy}`: GTAO eager-`select`/smoothstep/gamma WGSL, sync pipelines, `setConfig`/quality whitelists, sync `onSubmittedWorkDone` & isolated GPU teardown

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/fix-render-infra-passes-guards`

## Summary of Changes

Cohesive 4-pass render infrastructure hardening across `packages/render/src/{ambient,shader-debug,debug,scene-copy}/`:

1. **`packages/render/src/ambient/{gtao.wgsl,pass.ts,resources.ts,resources.test.ts}`**
   - **`gtao.wgsl`**: eliminated eager-`select()` `0/0` UB (`visSum / max(weightSum, 1e-4)`), guarded `smoothstep(fadeStart, max(fadeEnd, fadeStart + 1.0), linZ)`, and clamped `gamma = max(cfg.temporalParams.w, 0.0)` before `clamp(prev.x, lo, hi)`.
   - **`pass.ts`**: guarded `dims <= 0` in `AMBIENT_BLIT_WGSL` and clamped `textureDimensions(packedAoTex)` in `AMBIENT_PACK_R8_WGSL`; added sync `createComputePipeline`/`createRenderPipeline` fallbacks in `init()`; whitelisted `Object.hasOwn(DEFAULT_GTAO_CONFIG, k)` in `setConfig()` (closing prototype pollution / arbitrary key injection); guarded `Object.hasOwn(QUALITY_LEVEL_OF, ctx.quality)` in `encode()`; fixed `0`/non-finite `ext`/`targets` `internalWidth`/`internalHeight` fallback chain via `firstValidDim()`; nested `try { rpass?.end(); } finally { clear #blitAttachment.view }`; isolated every `.destroy()`/`.release()`/`obs.count()` across `init()`, `#ensureTargets()`, `#flushRetired()`, `#flushAllRetired()`, `#releaseTargets()`, and `destroy()`.
   - **`resources.ts`**: isolated `.destroy()` via `safeDestroy()` in constructor catch and `destroy()` so throwing `#paramsBuf.destroy()` never leaks `#fallbackTex`.

2. **`packages/render/src/shader-debug/{shader-debug.wgsl,probe.ts,pass.ts,pass.test.ts}`**
   - **`shader-debug.wgsl`**: clamped `let nearM = max(dbg.config.z, 1e-4);` at fragment entry.
   - **`probe.ts`**: isolated per-buffer `.destroy()` in `#releaseGpuResources()`, guarded nullish `data` and clamped `normX`/`normY` in `decodeProbeReadback()`, and wrapped `device.queue.onSubmittedWorkDone()` in `try/catch` + `Promise.resolve(...)` inside `queueMicrotask` so synchronous throws resolve the probe to `null` instead of escaping uncaught and wedging `#reading = true`.
   - **`pass.ts`**: guarded nullish `opts` in constructor, isolated `#releaseGpuResources()` via `safeDestroy()` after clearing handles, and nested `try { pass?.end(); } finally { clear #color.view }`.

3. **`packages/render/src/debug/{pass.ts,pass.test.ts}` & `packages/render/src/scene-copy/{pass.ts,pass.test.ts}`**
   - **`debug/pass.ts`**: guarded nullish `ctx.ring`/`ctx.origin`, isolated `destroy()` via `safeDestroy()` after clearing handles, and nested `try { pass?.end(); } finally { clear #color.view & #depth.view }`.
   - **`scene-copy/pass.ts`**: guarded nullish `targets.textures?.sceneCopy`.

## Verification

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS**
- `pnpm --filter @arcward/render exec biome check .`: **PASS** (`471` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/ambient/ src/shader-debug/ src/debug/ src/scene-copy/`: **PASS** (`6/6` files, `36/36` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/ambient/pass.browser.test.ts src/shader-debug/pass.browser.test.ts src/debug/pass.browser.test.ts`: **PASS** (`3/3` files, `12/12` tests, `2.29 s`; `ambient flat-plane warm encode CPU = 0.011 ms`, `footAo = 0.737`, `openAo = 1.000`, `behindEdgeAo = 1.000`)

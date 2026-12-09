# 2026-12-09 — Fix #1674: FaunaPass WGSL `pow(0)` UB, `internalSize.y` guard, partial-targets fallback & destroy/sync hardening

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Issue:** `#1674`
- **Branch:** `antigravity/fix-1674-fauna-wgsl-lifecycle`

## Changes (strictly inside `packages/render/src/fauna/`)

- `packages/render/src/fauna/fauna.wgsl`:
  - Replaced `pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 3.0)` (WGSL `pow(0.0, 3.0)` UB whenever `dot(N, V) >= 1.0`) with exact multiplication `let omv = clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0); let fresnel = omv * omv * omv;`.
  - Updated `invSize` guard to check both `frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5` before switching from `frame.viewport.zw` to `frame.internalSize.zw`.
- `packages/render/src/fauna/pass.ts`:
  - Validated `Number.isFinite(targets.internalWidth/Height) && >= 1` independently before overriding `ctx.width`/`ctx.height` on coalesced `sharedColorPass`.
  - Added synchronous `device.createRenderPipeline(pipelineDesc)` fallback when `createRenderPipelineAsync` is absent.
  - Nested `try { pass?.end(); } finally { ... }` in standalone `encode()` cleanup so `#colorAttachment.view`/`#depthAttachment.view` clear even if `pass.end()` throws on a lost device.
  - Wrapped each buffer `.destroy()` and `#shadows?.release()`/`#ambient?.release()` call independently in `try/catch` in `destroy()` so a lost-device buffer destroy error never leaks resource refcounts or skips cleanup.
- `packages/render/src/fauna/fauna.test.ts`:
  - Added regression assertions for partial/non-finite `targets` viewport fallback, WGSL `omv * omv * omv` and `internalSize.x/y` guards, sync `createRenderPipeline` fallback, and lost-device `destroy()` resilience.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `@arcward/render` `tsc --noEmit` & `biome check`: PASS (`0` errors / `0` issues)
- Node `src/fauna/fauna.test.ts`: **1/1 file, 6/6 tests PASS** (`269 ms`; `pack 1024 fauna: 0.2272 ms` normalised vs `0.250 ms` real budget)
- Chromium WebGPU `src/fauna/pass.browser.test.ts`: **1/1 file, 2/2 tests PASS** (`636 ms`; `gpu.fauna laptop p50=0.0306 ms`, `hero p50=0.0506 ms`, `0` WebGPU validation errors)

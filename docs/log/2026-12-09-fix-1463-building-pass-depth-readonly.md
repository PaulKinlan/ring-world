# 2026-12-09 — Fix `BuildingPass` `depthReadOnly` Coalescing Crash, TAA Dynres Viewport, Re-Init, and WGSL NaN Guards (`#1463`)

**Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)  
**Issue:** `#1463` (`bug(render/building): prevent depthReadOnly sharedColorPass WebGPU validation error under prepassRan, add TAA dynres viewport/scissor, shadows.flush(), re-init safety, and WGSL normalize NaN guards`)  
**Branch:** `antigravity/fix-1463-building-pass-depth-readonly`

## Root Causes

Auditing `packages/render/src/building/{pass.ts,building.wgsl}` ahead of live `?flags=building` activation revealed five concrete bugs:

1. **WebGPU validation error under M1.5 HiFi (`prepassRan === true`):** `BuildingPass` (order `212`, right after `TerrainPass` at `200`) does not participate in `PrepassPass` and binds a single pipeline with `depthWriteEnabled: true, depthCompare: 'greater'`. However, `encode()` coalesced whenever `hifi.sharedColorPass?.hasDepth` was true — including when `hifi.prepassRan === true`, where `TerrainPass` opened `sharedColorPass` with `depthReadOnly: true`. Drawing a depth-writing pipeline into a read-only depth attachment is a hard WebGPU validation error.
2. **Missing TAA dynamic-resolution viewport/scissor on coalesced path:** When coalescing into a writable non-prepass `sharedColorPass`, `BuildingPass` did not reset `setViewport`/`setScissorRect` from `ctx.targets?.internalWidth ?? ctx.width` / `internalHeight ?? ctx.height`.
3. **Missing `this.#shadows.flush()`:** `BuildingPass` bound `this.#shadows.bindGroup` at group 1 and sampled `shadowAt(...)` without flushing pending shadow uniform writes.
4. **Re-init lockout & attachment view leak:** `init()` never called `this.destroy()` or reset `#destroyed = false` (permanently locking out re-init after `destroy()`, and leaking prior GPU buffers/refs on double `init()`), and standalone `beginRenderPass` set `#colorAttachment.view`/`#depthAttachment.view` outside `try/finally` (and `destroy()` did not clear them).
5. **Unguarded `normalize()` NaN hazards in `building.wgsl`:** `normalize(frame.sunDir.xyz)`, `normalize(L + V)` at exact solar opposition, and normal transforms could produce `NaN` into HDR color/bloom.

## Changes

- `packages/render/src/building/pass.ts`:
  - Gates coalescing on `!hifi.prepassRan && hifi.sharedColorPass?.hasDepth`, so non-prepass writable depth passes still coalesce while M1.5 HiFi (`prepassRan === true`) flushes `terrain.equal` and opens a standalone writable depth pass cleanly.
  - Resets `setViewport` and `setScissorRect` from `hifi.targets.internalWidth/Height` (falling back to `ctx.width/height`) when coalesced.
  - Calls `this.#shadows.flush()` before drawing.
  - Calls `this.destroy()`, resets `#destroyed = false`, and fences `#initToken` before allocating GPU buffers inside `init()`; moves standalone `beginRenderPass` and attachment view writes inside `try/finally` and clears attachment views in `destroy()`.
- `packages/render/src/building/building.wgsl`:
  - Guards `in.normRough.xyz * invScale`, `cylinderRotateNormal(...)`, `in.worldNormal`, `frame.sunDir.xyz`, and `L + V` against zero-length normalization (`len2 > 1e-8`), and checks `frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5` for `ambientAt` screen-UV scaling.
- `packages/render/src/building/building.test.ts` & `packages/render/src/building/pass.browser.test.ts`:
  - Added Node unit tests for TAA dynres coalescing, `prepassRan === true` standalone fallback, throw-safe view clearing, mid-init cancellation, re-init after `destroy()`, and WGSL guards.
  - Added a real-WebGPU `ColorPassCoalescer` + `depthReadOnly: true` (`prepassRan: true`) validation test asserting `lastCoalesced === false`, `lastDrawCalls === 2`, and `popErrorScope() === null`.

## Verification

- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models`).
- `pnpm --filter @arcward/render typecheck` — PASS.
- `pnpm --filter @arcward/render exec biome check .` — PASS (`426` files, `0` issues).
- `pnpm --filter @arcward/render exec vitest run --project node src/building/` — PASS (**1/1 file, 7/7 tests**, `247 ms`; `pack 1024 parts = 0.2213 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/building/pass.browser.test.ts` — PASS (**1/1 file, 3/3 tests**, `692 ms`; `gpu.building laptop p50=0.0503 ms p95=0.4412 ms`, `hero p50=0.1195 ms p95=0.4665 ms`, real-WebGPU `depthReadOnly` + `prepassRan: true` `0` validation errors).

# 2026-12-09 — Fix #1565 (`atmosphere-hifi` dynres viewport, standalone view cleanup & WGSL guards)

- **Tool / Model:** Antigravity (`gemini-4-neon`), worker `contracts`
- **Issue:** `#1565`
- **Branch:** `antigravity/fix-1565-atmo-hifi-guards`

## What changed
- `packages/render/src/atmosphere-hifi/apply-pass.ts` & `hifi-sky-pass.ts`:
  - Size coalesced `sharedColorPass` viewport and scissor from `hifiCtx.targets.internalWidth` / `internalHeight` (falling back to `ctx.width` / `ctx.height` when absent or non-finite), preventing out-of-bounds viewport/scissor validation errors under TAA dynamic resolution scaling, and guard `typeof shared.encoder.setViewport === 'function'` / `setScissorRect` in `apply-pass.ts`.
  - Move standalone attachment view writes (`#color.view`, `#colorAttachment.view`, `#depthAttachment.view`) and `ctx.encoder.beginRenderPass(this.#passDesc)` inside `try/finally` (`pass?.end()` + unconditional view clearing) so thrown `beginRenderPass` calls never retain stale `GPUTextureView` references.
- `packages/render/src/atmosphere-hifi/hifi-sky.wgsl`:
  - Add `hskySafeUnproj` (guards singular `abs(p.w) <= 1e-12` in `vs`) and `hskySafeNormalize` (`inverseSqrt(max(len2, 1e-12))` + `select(..., len2 > 1e-12)`) guarding `cylN`, `sunCam`, solar-opposition `sunCam - dir` arch ocean specular `halfVec`, and `outerN`.
  - Clamp `a` via `max(a, 1e-12)` inside eager WGSL `select()` divisions `(b + sq) / max(a, 1e-12)` and `b / max(a, 1e-12)`.
- `packages/render/src/atmosphere-hifi/froxel.wgsl`:
  - Guard `clip1.xyz / clip1.w` with `if (abs(clip1.w) > 1e-12)` and normalize `rawDir` via clamped `inverseSqrt(max(dirLen2, 1e-12))`.
- `packages/render/src/atmosphere-hifi/apply.wgsl`:
  - Guard `clip1.xyz / clip1.w` with `if (abs(clip1.w) > 1e-12)`, clamp `textureLoad(depthTex, ...)` coordinates against `max(vec2<i32>(textureDimensions(depthTex, 0)) - vec2<i32>(1), vec2<i32>(0))`, and clamp `b / max(a, 1e-12)` inside eager `select()`.
- `packages/render/src/atmosphere-hifi/lifecycle.test.ts`:
  - Add regression test covering coalesced TAA dynres internal viewport/scissor sizing, minimal-encoder fallback, standalone `beginRenderPass` throw view cleanup on both passes, and all WGSL guards.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `@arcward/render` `tsc --noEmit` & `biome check .`: PASS (`434` files, `0` issues)
- Node Vitest `src/atmosphere-hifi/`: PASS (**4/4 files, 22/22 tests**, `543 ms`)
- Chromium WebGPU `src/atmosphere-hifi/pass.browser.test.ts` (Apple Metal 3): PASS (**1/1 file, 8/8 tests**, `2.20 s`, `golden atmo-hifi-seam-128x72.json: 0.02% pixels differ`, `0` validation errors)

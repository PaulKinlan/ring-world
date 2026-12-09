# 2026-12-09 — Fix #1629: `SkyLivingArtefactPass` standalone `beginRenderPass` `try/finally` & `signals.wgsl` guards

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** `#1629`
- **Branch:** `antigravity/fix-1629-sky-living-artefact-guards`
- **Owned files:**
  - `packages/render/src/sky-living-artefact/pass.ts`
  - `packages/render/src/sky-living-artefact/signals.wgsl`
  - `packages/render/src/sky-living-artefact/lifecycle.test.ts`

## Changes
1. **Standalone `beginRenderPass` `try/finally` view cleanup (`packages/render/src/sky-living-artefact/pass.ts`):**
   - Moved `#color.view = ctx.colorView`, `#depth.view = ctx.depthView`, and `ctx.encoder.beginRenderPass(this.#passDesc)` inside `try / finally` (`pass?.end()` with nested `finally` clearing both views), and restricted `setScissorRect` restoration in `finally` to coalesced `sharedColorPass` frames so a closing standalone pass never risks aborting `pass.end()` or leaking views.
2. **WGSL `nearP.w`, `quadIdx`, and `u32` guards (`packages/render/src/sky-living-artefact/signals.wgsl`):**
   - Clamped `quadIdx = min(inst, 15u)` in `vs` and `u.quads[min(in.quadIdx, 15u)]` in `fs`.
   - Tightened singular-`w` guard to `validW = abs(nearP.w) > 1e-6; safeW = select(1.0, nearP.w, validW); out.ray = select(vec3<f32>(0.0, 0.0, 1.0), nearP.xyz / safeW, validW);` (no eager div-by-zero).
   - Clamped `u32(max(q.d.x + 0.5, 0.0))` to avoid negative float-to-uint WGSL UB.
3. **Unit tests (`packages/render/src/sky-living-artefact/lifecycle.test.ts`):**
   - Added regression test verifying `#color.view` & `#depth.view` clearing on `beginRenderPass` throw and asserting all `signals.wgsl` guards.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint`: **PASS** (`446` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-living-artefact/`: **PASS** (`2/2` files, `13/13` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-living-artefact/pass.browser.test.ts`: **PASS** (`1/1` file, `2/2` tests, `246 ms`)

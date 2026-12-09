# 2026-12-09 — Fix DepthProbePass TAA dynres unprojection/deadlock and guard DebugGridPass/AtmospherePass cleanup (#1333)

Tool/model: `antigravity gemini-4-neon` (`terrain-fix`)
Branch: `antigravity/fix-1333-depthprobe-debug-atmo`
Issue: `#1333`

## What changed

1. **`packages/render/src/terrain/depth-probe.ts` (`DepthProbePass`):**
   - Updated `PROBE_WGSL` to derive `dims = max(vec2<i32>(textureDimensions(depthTex, 0)), vec2<i32>(1, 1))`, clamp `(px, py)` to `[0, dims - 1]`, unproject via `1.0 / vec2<f32>(dims)` instead of output `frame.viewport.zw`, and guard `abs(unproj.w) < 1e-12`.
   - Scaled output coordinates into `targets.internalWidth` / `targets.internalHeight` when TAA dynamic resolution differs from `ctx.width` / `ctx.height`.
   - Wrapped `ctx.encoder.beginComputePass({ label: 'depth-probe' })` in `try/finally` calling `pass.end()` and wrapped GPU encode in `try/catch` that resets `this.#reading = false` and rejects `req` on throw so future `samplePixels()` calls never deadlock.
2. **`packages/render/src/debug/pass.ts` (`DebugGridPass`):**
   - Wrapped `ctx.encoder.beginRenderPass(this.#desc)` in `try/finally` calling `pass.end()` and clearing `#color.view` and `#depth.view`.
3. **`packages/render/src/atmosphere/pass.ts` (`AtmospherePass`):**
   - Cleared `#color.view` and `#depth.view` in the existing `finally` block after `pass.end()`.
4. **Tests (`depth-probe.test.ts`, `debug/pass.test.ts`, `atmosphere/pass.test.ts`):**
   - Added Node unit tests covering TAA dynres coord scaling, encode-throw deadlock recovery + `try/finally` compute pass closure, `DebugGridPass` `try/finally` + attachment view clearing on throw, and `AtmospherePass` attachment view clearing on throw.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint` (`biome check .`, 385 files): PASS (`0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/depth-probe.test.ts src/debug/pass.test.ts src/atmosphere/pass.test.ts`: **3/3 files, 7/7 tests PASS** (`257 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/debug/pass.browser.test.ts src/atmosphere/pass.browser.test.ts src/terrain/pass.browser.test.ts`: **3/3 files, 25/25 tests PASS** (`6.57 s`, `atmos-seam-128x72.json: 0.00% pixels differ`)

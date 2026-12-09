# Session log: Fix DepthProbePass TAA dynres unprojection, OOM buffer rollback, and encode error recovery (#1331)

- **Date:** 2026-12-09
- **Agent:** Antigravity (Gemini 4 Neon, `bank-lip`)
- **Issue:** #1331
- **Branch:** `antigravity/fix-1331-depth-probe-dynres`

## What changed

Fixed three bugs in `packages/render/src/terrain/depth-probe.ts` (and added regression coverage in `packages/render/src/terrain/depth-probe.test.ts`):

1. **TAA dynamic-resolution unprojection & WGSL guards (`PROBE_WGSL`):**
   - Replaced `frame.viewport.zw` (`1 / outputSize`) with `dims = max(vec2<i32>(textureDimensions(depthTex, 0)), vec2<i32>(1, 1))` and `invDims = 1.0 / vec2<f32>(dims)` so depth unprojection stays exact when M1.5 TAA dynamic resolution scales `internalSize < outputSize`.
   - Clamped `(px, py)` against `dims - 1` inside WGSL before `textureLoad`, and guarded `abs(unproj.w) <= 1e-6` before dividing `unproj.xyz / unproj.w`.
   - Preferred `targets.internalWidth` / `targets.internalHeight` (falling back to `ctx.width` / `ctx.height`) with `Number.isFinite` checks when clamping requested pixel coordinates on CPU.
2. **OOM buffer rollback in `init()`:**
   - Wrapped sequential creation of `#reqBuf`, `#outBuf`, and `#readBuf` in `try/catch` that destroys any already-allocated buffers before rethrowing.
3. **Compute-pass `try/catch` cleanup & `#reading` recovery in `encode()`:**
   - Pre-allocated `readonly #passDesc: GPUComputePassDescriptor = { label: 'depth-probe' }`.
   - Wrapped `writeBuffer`, `createBindGroup`, `beginComputePass`, `dispatchWorkgroups`, and `copyBufferToBuffer` in `try/catch` so any synchronous encode error closes `pass?.end()`, resets `this.#reading = false`, and rejects `req` cleanly instead of permanently wedging `#reading = true`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
- `pnpm --filter @arcward/render typecheck`: **PASS**.
- `pnpm --filter @arcward/render lint`: **PASS** (`385` files, `0` issues).
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/depth-probe.test.ts`: **1/1 file, 3/3 tests PASS**.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/pass.browser.test.ts`: **1/1 file, 17/17 tests PASS**.

# 2026-12-09 — Fix `#2068`: `render/underground-caves` WGSL `u32`/freq clamps, `[0, 1)` wrap edge, `createPipelineLayout` leak, isolated teardown & partial targets

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Issue:** `#2068`
- **Branch:** `antigravity/fix-2068-render-underground-caves-guards`

## Summary of Changes

1. **`packages/render/src/underground-caves/underground-caves.wgsl`**
   - Clamped `cave.box.z` to `[0.0, 1.0]` before `u32(clamp(cave.box.z, 0.0, 1.0) * 65535.0) * 1301u`, eliminating negative/overflow `u32` cast UB.
   - Clamped `cave.box.w / 0.45` to `[0.0, 1.0]` so negative `maxPulseHz` cannot produce negative pulse frequency.

2. **`packages/render/src/underground-caves/config.ts`**
   - Added `wrapUnit(value, period)` in `computeCaveWrapInto()` so tiny negative coordinates (`-1e-17`) and negative exact multiples (`-24`, `-14`) never round to `1.0` or `-0`, preserving the strict `[0, 1)` invariant.
   - Guarded nullish `ring`/`wrap`/`state`/RGB arrays, non-finite `seedU32`, and negative HDR RGB values in `computeCaveGlowStateInto()` and `packCaveGlowUniforms()`.

3. **`packages/render/src/underground-caves/pass.ts`**
   - Wrapped `device.createPipelineLayout(...)` and pipeline creation inside `try/catch` so throwing `createPipelineLayout` cleans up `paramsBuffer` instead of leaking it.
   - Added `safeDestroy()` across `init()` catch/cancel and `destroy()` (clearing references prior to destroy) so device-lost/double-destroy throws never abort teardown or mask original init errors.
   - Added overflow-safe modulo-24 `camAbsS` fallback (`lcm(TILE_BASE_M=64, 24) = 192 = 3 * 64`) when `absS(ctx.view)` overflows at extreme finite `ts0` (`1e308`).
   - Hardened coalesced viewport/scissor resolution so `targets.internalWidth`/`internalHeight` values that are `0` or non-finite fall back to `ctx.width`/`ctx.height`.
   - Nested `try { rp?.end(); } finally { clear #colorAttachment.view }` in `encode()`.

4. **`packages/render/src/underground-caves/config.test.ts` & `pass.test.ts`**
   - Added regression tests (`#2068`) covering `-1e-17` / `-24` / `-14` wrap edges, nullish/negative uniform packing, WGSL `u32`/`freq` clamps, throwing `createPipelineLayout` + throwing `buffer.destroy()`, `0`/`NaN` `targets` fallback, extreme `ts0 = 1e308`, throwing `rp.end()` view cleanup, and idempotent throwing `destroy()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS**
- `pnpm --filter @arcward/render exec biome check .`: **PASS** (`467` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/underground-caves/`: **PASS** (`2/2` files, `9/9` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/underground-caves/pass.browser.test.ts`: **PASS** (`1/1` file, `3/3` tests, `1.49 s`, `warm frame CPU best=0.100 ms`, budget `0.5 ms`)

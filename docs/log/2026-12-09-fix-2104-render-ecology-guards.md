# 2026-12-09 — Fix `#2104`: `render/ecology` WGSL `pulseFreq` clamp, strict `[0, 1)` wrap, prototype quality key, `0`-target fallback, extreme `ts0` & isolated teardown

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Issue:** `#2104`
- **Branch:** `antigravity/fix-2104-render-ecology-guards`

## Summary of Changes

1. **`packages/render/src/ecology/ecology.wgsl`**
   - Clamped `eco.box.w / 0.25` to `[0.0, 1.0]` at both `pulseFreq` sites so negative `maxPulseHz` cannot produce negative pulse frequency.

2. **`packages/render/src/ecology/types.ts`**
   - Used prototype-safe `Object.hasOwn(QUALITY_LEVEL_OF, quality)` in `ecologyInstanceCountForQuality()`.
   - Replaced `floorMod(...) / period` with `wrapUnit()` in `computeEcologyCameraWrapInto()` so tiny negative coords (`-1e-17`) and negative exact multiples never round to `1.0` or `-0` (preserving strict `[0, 1)`).
   - Guarded nullish `ring`/`wrap`/`blend`/`starRgb`/`sunDirLocal`, non-finite `seedU32`/`pulseHz`/`seasonSin`, and negative HDR `starRgb` in `computeEcologyBlendInto()` and `packEcologyUniformsInto()`.

3. **`packages/render/src/ecology/pass.ts`**
   - Fixed partial `targets` resolution so `targets.internalWidth`/`internalHeight` values that are `0` or `< 1` fall back to `ctx.width`/`ctx.height` instead of skipping the frame with `zero-viewport`.
   - Added overflow-safe modulo-28 `wrapAbsS` fallback (`lcm(TILE_BASE_M = 64, 28) = 448 = 7 * 64`) when `absS(ctx.view)` overflows at extreme finite `ts0` (`1e308`).
   - Guarded missing `ring.star?.colorRGB` and normalized boolean/nullish setters (`setActive`, `setReducedMotion`, `setEcologyState`, `setDebugOverride`).
   - Added `safeDestroy()` across `init()` catch and `destroy()` (clearing all handles before destroying) and nested `try { rp?.end(); } finally { clear #colorAttachment.view }` in `encode()`.

4. **`packages/render/src/ecology/pass.test.ts`**
   - Added regression test `#2104` covering WGSL `pulseFreq` clamp, prototype quality key, `-1e-17` / `-box` wrap edges, nullish/negative uniform packing, `0`/`-4` `targets` fallback, extreme `ts0 = 1e308`, throwing `rp.end()` view cleanup, and idempotent throwing `destroy()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS**
- `pnpm --filter @arcward/render exec biome check .`: **PASS** (`467` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/ecology/`: **PASS** (`1/1` file, `5/5` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/ecology/pass.browser.test.ts`: **PASS** (`1/1` file, `2/2` tests, `1.87 s`, `frame CPU+submit: best=0.120 ms`)

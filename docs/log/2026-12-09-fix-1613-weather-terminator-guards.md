# 2026-12-09 — Fix #1613: `TerminatorWeatherPass` WGSL `pow(0)` / `depthTex` / `u32` guards, `beginRenderPass` `try/finally`, and partial-`targets` fallback

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** `#1613`
- **Branch:** `antigravity/fix-1613-weather-terminator-guards`
- **Owned files:**
  - `packages/render/src/weather-terminator/weather-terminator.wgsl`
  - `packages/render/src/weather-terminator/pass.ts`
  - `packages/render/src/weather-terminator/pass.test.ts`

## Changes
1. **WGSL `pow(0)` UB elimination (`packages/render/src/weather-terminator/weather-terminator.wgsl`):**
   - Replaced `pow(max(0.0, dot(rayDir, sunDir)), 4.0)` with exact squaring (`fwd2 * fwd2`) and `pow(max(0.0, halfVec.z), 20.0)` with exact squaring (`hz8 * hz8 * hz4`), eliminating WGSL `pow(0.0, y)` UB on the anti-solar hemisphere and whenever `halfVec.z <= 0`.
2. **WGSL `depthTex` zero-dimension & `u32` seed guards (`packages/render/src/weather-terminator/weather-terminator.wgsl`):**
   - Added early return `if (dims.x <= 0 || dims.y <= 0) { return vec4<f32>(0.0); }` before `textureLoad(depthTex, ...)` and clamped `max(tw.mistColor.w, 0.0)` before `u32(...)` conversion.
3. **Standalone `beginRenderPass` `try/finally` & finite `targets` fallback (`packages/render/src/weather-terminator/pass.ts`):**
   - Moved `this.#colorAttachment.view = ctx.colorView` and `ctx.encoder.beginRenderPass(this.#passDesc)` inside `try / finally` (`rp?.end()` + unconditional `this.#colorAttachment.view = undefined`) so `ctx.colorView` is never retained if `beginRenderPass` throws.
   - Validated `Number.isFinite(tW) && tW >= 1` / `Number.isFinite(tH) && tH >= 1` before overriding `ctx.width`/`ctx.height` on coalesced `sharedColorPass` frames.
4. **Unit tests (`packages/render/src/weather-terminator/pass.test.ts`):**
   - Added assertions covering all WGSL guards, partial/non-finite `targets.internalWidth/Height` fallback to `ctx.width`/`ctx.height`, and `beginRenderPass` throw view cleanup.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint`: **PASS** (`434` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/weather-terminator/`: **PASS** (`2/2` files, `4/4` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/weather-terminator/pass.browser.test.ts`: **PASS** (`1/1` file, `4/4` tests, `283 ms`; `warm frame CPU best=0.190 ms` vs `0.5 ms` budget)

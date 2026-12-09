# 2026-12-09 — Fix #1655: `WeatherPass` WGSL inverted-`smoothstep` / `pow(0)` / `depthTex` / `u32` guards & `beginRenderPass` / `targets` hardening

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** `#1655`
- **Branch:** `antigravity/fix-1655-weather-wgsl-lifecycle`
- **Owned files:**
  - `packages/render/src/weather/weather.wgsl`
  - `packages/render/src/weather/pass.ts`
  - `packages/render/src/weather/weather.test.ts`

## Changes
1. **WGSL inverted-edge `smoothstep` UB elimination (`packages/render/src/weather/weather.wgsl`):**
   - Replaced `smoothstep(0.065, 0.0, dx)` in `rainLayer` with `1.0 - smoothstep(0.0, 0.065, dx)` and `smoothstep(0.16, 0.02, dist)` in `snowLayer` with `1.0 - smoothstep(0.02, 0.16, dist)` so all `smoothstep(low, high, x)` calls satisfy WGSL's `low < high` precondition.
2. **WGSL `pow(0)` / `depthTex` / `u32` guards (`packages/render/src/weather/weather.wgsl`):**
   - Guarded wet grazing sheen via `let omz = clamp(1.0 - abs(viewDir.z), 0.0, 1.0); let grazing = select(0.0, pow(max(omz, 1e-6), 2.2), omz > 1e-6);` (no eager `pow(0.0, 2.2)` UB).
   - Added `if (dims.x <= 0 || dims.y <= 0) { return vec4<f32>(0.0); }` before `textureLoad(depthTex, ...)` and clamped `u32(max(wu.metrics.x + 0.5, 0.0))`.
3. **`WeatherPass.encode()` lifecycle & partial-`targets` fallback (`packages/render/src/weather/pass.ts`):**
   - Validated `Number.isFinite(tW) && tW >= 1` / `Number.isFinite(tH) && tH >= 1` before overriding `ctx.width`/`ctx.height` on coalesced `sharedColorPass`.
   - Moved `this.#colorAttachment.view = ctx.colorView` inside `try` so `finally` unconditionally clears it even if `beginRenderPass` throws.
4. **Unit tests (`packages/render/src/weather/weather.test.ts`):**
   - Added regression assertions covering all WGSL guards, partial/non-finite `targets.internalWidth/Height` fallback, and `beginRenderPass` throw view clearing.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint`: **PASS** (`446` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/weather/weather.test.ts`: **PASS** (`1/1` file, `5/5` tests; `609 ns/frame`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/weather/pass.browser.test.ts`: **PASS** (`1/1` file, `2/2` tests, `172 ms`)

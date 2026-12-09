# 2026-12-09 — Fix #1601: `ToneMap` WGSL eager-select `pow(0)` / `+Inf` guards and `beginRenderPass` `try/finally`

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** `#1601`
- **Branch:** `antigravity/fix-1601-frame-tonemap-guards`
- **Owned files:**
  - `packages/render/src/frame/tonemap.ts`
  - `packages/render/src/frame/tonemap.test.ts`

## Changes
1. **WGSL eager-`select()` `pow(0)` UB elimination (`packages/render/src/frame/tonemap.ts`):**
   - Clamped the `pow()` base in `srgb(c)` to `max(c, vec3<f32>(0.0031308))` before `select(hi, lo, c <= vec3<f32>(0.0031308))`, eliminating undefined `pow(0.0, 1.0 / 2.4)` on every black pixel while keeping values `> 0.0031308` bit-identical.
2. **WGSL degenerate-dimension & `+Inf` ACES guards (`packages/render/src/frame/tonemap.ts`):**
   - Added an early return (`vec4<f32>(0.0, 0.0, 0.0, 1.0)`) if `textureDimensions(scene)` has `dims.x <= 0 || dims.y <= 0`.
   - Clamped `exposure` (`min(frame.time.w, 65504.0)`) and the ACES input (`min(max(hdr, vec3<f32>(0.0)) * exposure, vec3<f32>(65504.0))`) so upstream `+Inf` HDR pixels or exposure cannot produce `0 * Inf` or `Inf / Inf = NaN` in `aces()`.
3. **`ToneMap.encode()` `try/finally` pass & swapchain-view cleanup (`packages/render/src/frame/tonemap.ts`):**
   - Moved `this.#attachment.view = canvas` and `encoder.beginRenderPass(this.#desc)` inside `try / finally` with `pass?.end()` and unconditional `this.#attachment.view = undefined as unknown as GPUTextureView`, preventing retained swapchain views if `beginRenderPass` throws.
4. **Unit tests (`packages/render/src/frame/tonemap.test.ts`):**
   - Added 5 regression tests covering the WGSL guards, bind-group caching, normal draw cleanup, `beginRenderPass` throw cleanup, and `draw` throw cleanup.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint`: **PASS** (`435` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/tonemap.test.ts`: **PASS** (`1/1` file, `5/5` tests, `4 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/renderer.browser.test.ts`: **PASS** (`1/1` file, `9/9` tests, `589 ms`; golden `28/9216`, seam vs far `0/9216`, CPU `0.019 ms`)

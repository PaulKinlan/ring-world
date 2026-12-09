# 2026-12-09 — Fix #1727: `FrameUniformWriter` `ring=null` reset & degenerate-ring/exposure guards, and `TextureOutput` isolated `destroy()`

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** `#1727`
- **Branch:** `antigravity/fix-1727-frame-uniforms-output-guards`
- **Owned files:**
  - `packages/render/src/frame/uniforms.ts`
  - `packages/render/src/frame/output.ts`
  - `packages/render/src/frame/uniforms.test.ts`

## Changes
1. **`FrameUniformWriter.write()` (`packages/render/src/frame/uniforms.ts`):**
   - Reset `v.ring`, `v.cameraRing` (keeping `camU`/`camH`), `#light`, and `v.time[1]` when `ring === null` so switching off a ring never leaves stale prior-ring uniforms.
   - Sanitized `v.ring[0..3]` via `finiteOr(..., 0)` and gated `deltaAlong()`, `ringFraction()`, and `Math.max(1000, ring.radiusM)` on finite positive `circumferenceM`/`radiusM`.
   - Clamped `exposure <= 65504` so huge float64 exposures never overflow to `+Inf` when packed into float32 `this.data`, and normalized `v.time[2]` to non-negative `[0, 16777216)`.
2. **`TextureOutput` (`packages/render/src/frame/output.ts`):**
   - Wrapped old-texture `t?.destroy()` in `current()` and `this.#texture?.destroy()` in `destroy()` inside `try/catch` (matching `CanvasOutput.destroy()`) so lost-device throws never leak a newly allocated `next` texture or leave `#texture` non-null.
3. **Unit tests (`packages/render/src/frame/uniforms.test.ts`):**
   - Added regression test covering `ring -> null` uniform clearing, negative `frameIndex`, `1e40` float32 exposure clamping, degenerate `0`/`NaN` ring geometry, and throwing `TextureOutput` `destroy()` isolation in both `current()` and `destroy()`.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint`: **PASS** (`446` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/uniforms.test.ts`: **PASS** (`1/1` file, `5/5` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/renderer.browser.test.ts`: **PASS** (`1/1` file, `9/9` tests, `449 ms`; golden `28/9216`, seam vs far `0/9216`, CPU `0.021 ms`)

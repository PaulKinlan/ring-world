# 2026-12-10 — O'Neill Mirror Glint Render Pass Polish (`?flags=oneill-mirror-glint`, order `371`)

- **Agent / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`, PR `#133`)
- **Branch:** `antigravity/feat-render-oneill-mirror-glint-polish`
- **Owned Scope:** `packages/render/src/oneill-mirror-glint/**` + this new log file.

## What Changed

1. **`packages/render/src/oneill-mirror-glint/model.ts`:**
   - Fixed real defaulted O'Neill Option B skip bug: exported `oneillMirrorGlintBandPairCount(ring)` (normalizing explicit `bands >= 2` via `windowBandPairCount(ring)` and defaulting omitted or non-finite `bands` on `ends === 'caps'` + trimmed case-insensitive `'oneill-banded-v1'` -> `3` pairs `3L+3W`, `0` on Option A `bands < 2` or open rings) and wired it into `packOneillMirrorGlintInto` so defaulted Option B cylinders activate cleanly instead of skipping as `'option-a'`.
   - Added overflow-safe `wrapMirrorGlintAbsS(view, circM)` (`TILE_BASE_M`) for extreme `view.ts0`.
   - Froze `lightTimeS = reducedMotion ? 0 : timeS` before `lightAtInto` so `sunElevRad` and `strength` stay bit-for-bit stable across advancing `timeS` under `reducedMotion === true`.
2. **`packages/render/src/oneill-mirror-glint/oneill-mirror-glint.wgsl`:**
   - Replaced channel-independent `f16` `min((mirrorTerm + mullionTerm) * scale, maxHdr)` (which preserves `NaN` under Metal 3 fast-math and skews warm solar-gold mirror hues toward white) with IEEE-754 `NaN`/`+Inf`-safe hue-preserving `f32` `clampMirrorGlintHdr(rgb, maxHdr)` at the single `fs()` exit.
   - Added `[0.0, 64.0]` ordered-comparison pre-`mg_f`/`mg_vec3` sanitization on `mg.cyl1.w` (`strength`), `mg.mirrorCol.rgb`, and `mg.mullionCol.rgb`.
3. **`packages/render/src/oneill-mirror-glint/pass.ts`:**
   - Resolved `sharedColorPass` & `sharedPipe` BEFORE requiring standalone `ctx.colorView` / `ctx.encoder` / `beginRenderPass` and checked `this.#layout` before `writeBuffer` so coalesced callers omitting standalone views coalesce cleanly with zero wasted uploads.
   - Added zero-alloc `#lastUploadedUniforms` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion`) and `lastUsedF16` mirror (both reset cleanly in `destroy()`).
4. **`packages/render/src/oneill-mirror-glint/{pass.test.ts,pass.browser.test.ts}`:**
   - Added Node test pinning defaulted Option B `3L+3W` activation, `clampMirrorGlintHdr` & `mirrorRgbSafe`/`mullionRgbSafe`, `sharedColorPass` coalescing without standalone `colorView`/`encoder`, `128 B -> 0 B` steady-state `reducedMotion` upload deduplication, and `destroy()` resets.
   - Added Apple Metal 3 Chromium WebGPU test verifying prebuilt `f32`/`f16` `getCompilationInfo()` zero errors, defaulted Option B `3L+3W` real rendering (`lit > 20`, `lastUsedF16`), and `0`-byte steady-state `reducedMotion` upload deduplication.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/oneill-mirror-glint/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/oneill-mirror-glint/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 9/9 PASS (`1.10 s`; `packOneillMirrorGlintInto normalised=1099.4 ns/frame (0.00110 ms)` vs `0.05 ms` budget)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/oneill-mirror-glint/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`262 ms`, `0` GPU validation errors; `1080p high warm encode: normalised=0.0400 ms, f16=true, software=false` vs `0.25 ms` budget; defaulted Option B `3L+3W` lit `> 20` px, `lastUploadedBytes === 0` on steady-state `reducedMotion`)**

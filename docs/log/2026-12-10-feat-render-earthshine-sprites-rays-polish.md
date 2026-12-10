# 2026-12-10 — Polish `arch-earthshine`, `upper-sprites`, and `anticrepuscular-rays` Render Passes

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
**Branch:** `antigravity/feat-render-earthshine-sprites-rays-polish`

## Summary

Cohesive 3-pass WebGPU render polish bundle covering `packages/render/src/{arch-earthshine,upper-sprites,anticrepuscular-rays}/**`:

1. **`arch-earthshine/` (`?flags=arch-earthshine`, order `367`):**
   - `arch-earthshine.wgsl`: offscreen `z = 0.0` vertex clip-reject (`select(2.0, ndc.x/y, hasDepthTex)`), Metal-3 ordered finite bounds on `strength`/`dirLen2` (zero `x == x`, zero `discard`, bare `normalize` replaced with guarded `inverseSqrt`), pre-`f16` color clamp, and hue-preserving `clampArchEarthshineHdr` using `maxHdr / max(peak, 1e-6)`.
   - `model.ts`: exported overflow-safe `wrapArchEarthshineAbsS` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`), trimmed lowercase `'wrecked'`, and froze both `lightAtInto` samples under `reducedMotion`.
   - `pass.ts`: `#initToken`-guarded async-to-sync + `shader-f16 -> f32` compile fallback + post-`createBuffer` abort guard, pre-`writeBuffer` coalesced/`#layout`/standalone context guards, and zero-alloc bit-exact `Uint32Array` uniform upload dedup (`lastUploadedBytes === 0` steady state).

2. **`upper-sprites/` (`?flags=upper-sprites`, order `398`):**
   - `upper-sprites.wgsl`: removed `discarded` wording from comments, added offscreen `z = 0.0` vertex clip-reject (`vec4<f32>(2.0, 2.0, 0.0, 1.0)`), replaced bare `normalize(rawRay)` with ordered finite `rawRayLen2` + `inverseSqrt`, ordered finite `strength` guard, and hue-preserving `clampUpperSpritesHdr` using `maxHdr / max(peak, 1e-6)`.
   - `model.ts`: exported overflow-safe `wrapUpperSpritesAbsS` + `upperSpritesOneillBandPairCount` (even/odd `<= 12`, defaulted `generator: 'oneill-banded-v1' -> 3`, Option A `bands < 2 -> 0`), trimmed lowercase `'wrecked'`, froze `lightAtInto` under `effectiveReducedMotion`, and added zero-alloc optional `resultOut` (`MutableUpperSpritesPackResult`) wired via `scratch.result` in `pass.ts`.
   - `pass.ts`: `#initToken`-guarded async-to-sync + `shader-f16 -> f32` fallback + post-`createBuffer` abort guard, `scratch.result` reuse, and bit-exact `Uint32Array` uniform upload dedup (`lastUploadedBytes === 0` steady state).

3. **`anticrepuscular-rays/` (`?flags=anticrepuscular-rays`, order `359`):**
   - `anticrepuscular-rays.wgsl`: offscreen `z = 0.0` vertex clip-reject (`select(ndc.x/y, 2.0, inactive)`) with ordered finite `ar.antiSun.w`, ordered finite `strength`/`dirLen2` guards (bare `normalize` replaced with guarded `inverseSqrt`), pre-`f16` `in.warmCol` clamp, and hue-preserving `clampAnticrepuscularRaysHdr` using `maxHdr / max(peak, 1e-6)`.
   - `model.ts`: exported overflow-safe `wrapAnticrepuscularRaysAbsS`, trimmed lowercase `'wrecked'`, and froze `lightAtInto` under `reducedMotion`.
   - `pass.ts`: `#initToken`-guarded async-to-sync + `shader-f16 -> f32` fallback + post-`createBuffer` abort guard, top-guard `!this.#layout`, and bit-exact `Uint32Array` uniform upload dedup (`lastUploadedBytes === 0` steady state).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/arch-earthshine/ packages/render/src/upper-sprites/ packages/render/src/anticrepuscular-rays/`: 15 files, 0 issues
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/render` Node Vitest (`src/{arch-earthshine,upper-sprites,anticrepuscular-rays}/pass.test.ts src/frame/passes.test.ts`): 4/4 files, 22/22 PASS
  - `packArchEarthshineInto`: `0.00109 ms/frame` (`1091.7 ns`, budget `< 0.05 ms`)
  - `packUpperSpritesInto`: `0.03538 ms/frame` (budget `<= 0.05 ms`)
  - `packAnticrepuscularRaysInto`: `0.00099 ms/frame` (`990.0 ns`, budget `< 0.05 ms`)
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/{arch-earthshine,upper-sprites,anticrepuscular-rays}/pass.browser.test.ts`): 3/3 files, 6/6 PASS (`2.44 s`, `0` GPU validation errors, `f16=true`, `software=false`, `lastUploadedBytes === 0` steady state under `reducedMotion`):
  - `arch-earthshine` 1080p high CPU encode: `0.0200 ms` (budget `< 0.05 ms`)
  - `anticrepuscular-rays` 1080p high CPU encode: `0.0275 ms/frame` (budget `< 0.08 ms`)
  - `upper-sprites` 1080p high full readback frame: `6.1300 ms` (budget `<= 16.6 ms`)

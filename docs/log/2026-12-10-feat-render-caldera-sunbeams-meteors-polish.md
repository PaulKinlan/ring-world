# 2026-12-10 — Polish `caldera-glow`, `arch-sunbeams`, and `meteor-shower` Render Passes

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
**Branch:** `antigravity/feat-render-caldera-sunbeams-meteors-polish`

## Summary

Cohesive 3-pass WebGPU instanced atmospheric/volcanic render polish bundle covering `packages/render/src/{caldera-glow,arch-sunbeams,meteor-shower}/**`:

1. **`caldera-glow/` (`?flags=caldera-glow`, order `392`):**
   - `caldera-glow.wgsl`: switched culled vertices from `vec4<f32>(0.0, 0.0, 2.0, 1.0)` to offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)`; added Metal-3 ordered finite guards on `glowGain`, `dist2`, and `heatVis`; clamped `ventData.x` prior to `f16` cast and wrapped `phase`; replaced channel-desaturating `min(..., maxHdr)` with hue-preserving `clampCalderaGlowHdr` using `safeCap / max(peak, 1e-6)`.
   - `placement.ts`: exported overflow-safe `wrapCalderaGlowAbsS` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`) and `calderaGlowOneillBandPairCount` (supporting defaulted `generator: 'oneill-banded-v1' -> 3`, capped `<= 12`, wired into `isCalderaGlowInOneillWindow` and cache key); trimmed lowercase `'wrecked'`; froze `lightAtInto` under `reducedMotion`.
   - `pass.ts`: `#initToken`-guarded async-to-sync + `shader-f16 -> f32` compile fallback + post-`createBuffer` abort guard; bit-exact `Uint32Array` dedup on both uniform and storage buffers (`lastUploadedBytes === 0` steady state).

2. **`arch-sunbeams/` (`?flags=arch-sunbeams`, order `342`):**
   - `sunbeams.wgsl`: switched culled vertices from `z = -1.0` to offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)`; replaced `length(...)` divisions with Metal-3 ordered finite `dot` + `inverseSqrt`; clamped `tint`/`shaftScale` prior to `f16` casts; upgraded `sbClampHdr` to Metal-3 ordered finite `f32` hue-preserving clamp using `SB_HDR_CAP / max(peak, 1e-6)`.
   - `sunbeams.ts`: exported overflow-safe `wrapArchSunbeamsAbsS` and `safeArchSunbeamsDeltaS` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`); wrapped active `timeS` with `floorMod(..., 3600)`.
   - `pass.ts`: `#initToken`-guarded async-to-sync + `shader-f16 -> f32` compile fallback + post-`createBuffer` abort guard; moved `!layout`/coalesced/standalone guards strictly before packing and `writeBuffer`; bit-exact `Uint32Array` dedup on both uniform and storage buffers (`lastUploadedBytes === 0` steady state).

3. **`meteor-shower/` (`?flags=meteor-shower`, order `350`):**
   - `meteors.wgsl`: switched culled vertices from `z = -1.0` to offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)`; upgraded `msSafeNorm3`, `trailLen2`, `headLen2`, `axialLen2`, and `clip.w` to Metal-3 ordered finite bounds; clamped `tint`/`colScale` prior to `f16` casts; added hue-preserving `clampMeteorShowerHdr` using `safeCap / max(peak, 1e-6)`.
   - `meteors.ts`: exported overflow-safe `wrapMeteorShowerAbsS`, `safeMeteorShowerDeltaS`, and `meteorShowerOneillBandPairCount` (supporting defaulted `generator: 'oneill-banded-v1' -> 3`, capped `<= 12`, wired into `isMeteorBlockedByOneillHull`); wrapped active `timeS` with `floorMod(..., 3600)`.
   - `pass.ts`: `#initToken`-guarded async-to-sync + `shader-f16 -> f32` compile fallback + post-`createBuffer` abort guard; moved `!layout`/coalesced/standalone guards strictly before packing and `writeBuffer` (allowing coalesced draws without standalone `colorView`/`beginRenderPass`); bit-exact `Uint32Array` dedup on both uniform and storage buffers (`lastUploadedBytes === 0` steady state).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/caldera-glow/ packages/render/src/arch-sunbeams/ packages/render/src/meteor-shower/`: 12 files, 0 issues
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/render` Node Vitest (`src/{caldera-glow,arch-sunbeams,meteor-shower}/pass.test.ts src/frame/passes.test.ts`): 4/4 files, 21/21 PASS (`1.49 s`; `cpu.caldera-glow warm packCalderaGlowInto = 0.0026 ms/frame`)
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/{caldera-glow,arch-sunbeams,meteor-shower}/pass.browser.test.ts`): 3/3 files, 5/5 PASS (`2.19 s`, `0` GPU validation errors, `f16=true`, `software=false`, `lastUploadedBytes === 0` steady state under `reducedMotion`):
  - `gpu.caldera-glow` 1080p high (64 vents, coalesced, 0-probe cache hit): `0.0325 ms/frame`
  - `arch-sunbeams` 1080p high: `0.0400 ms`
  - `meteor-shower` 1080p high: `0.0400 ms`

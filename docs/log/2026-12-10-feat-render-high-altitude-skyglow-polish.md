# 2026-12-10 — Cohesive 3-Pass High-Altitude Sky-Glow Polish (`nacreous-clouds/`, `noctilucent-clouds/`, `airglow-limb/`)

- **Agent / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-high-altitude-skyglow-polish`
- **Scope (`owns`):**
  - `packages/render/src/nacreous-clouds/{nacreous-clouds.wgsl,model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `packages/render/src/noctilucent-clouds/{noctilucent-clouds.wgsl,model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `packages/render/src/airglow-limb/{airglow-limb.wgsl,model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `docs/log/2026-12-10-feat-render-high-altitude-skyglow-polish.md`

## What Was Done

1. **`packages/render/src/nacreous-clouds/` (`?flags=nacreous-clouds`, order `354`):**
   - `nacreous-clouds.wgsl`: switched VS missing-depth clip-reject from `z = 2.0` to offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)`; upgraded `strength`, `dirLen2Alt`, and `dirLen2` to Metal-3 ordered finite bounds; replaced per-channel `min(...)` with hue-preserving `clampNacreousCloudsHdr` using `maxHdr / max(peak, 1e-6)` (zero `x == x`, zero `discard`, Metal-3 fast-math safe).
   - `model.ts`: exported overflow-safe `wrapNacreousCloudsAbsS(pos, circumferenceM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`); normalized trimmed lowercase `wrecked` condition; froze `lightAtInto` time under `reducedMotion`.
   - `pass.ts`: added `#initToken`-guarded async-to-sync + `shader-f16 -> f32` fallback + post-`createBuffer` abort guard; moved `shared`/`sharedPipe`/`#layout`/standalone target validation BEFORE `packNacreousCloudsInto` & `writeBuffer` (so coalesced draws need no standalone `encoder`/`colorView`); added zero-alloc bit-exact `Uint32Array` uniform upload dedup (`lastUploadedBytes === 0` steady state).
2. **`packages/render/src/noctilucent-clouds/` (`?flags=noctilucent-clouds`, order `366`):**
   - `noctilucent-clouds.wgsl`: switched VS missing-depth clip-reject from `z = 2.0 * max(vFwd, 1.0)` to offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)`; replaced bare `normalize(in.localRay)` with Metal-3 ordered finite `lrLen2` guard + `inverseSqrt`; added ordered finite `strength` guard; sanitized `nc.starAndWarmth.xyz` before `ncvec3` (`f16`) cast; added hue-preserving `clampNoctilucentCloudsHdr` (`maxHdr / max(peak, 1e-6)`).
   - `model.ts`: exported overflow-safe `wrapNoctilucentCloudsAbsS`; normalized trimmed lowercase `wrecked`; replaced `input.timeS % 3600` with `floorMod(input.timeS, 3600)`; added `lastUploadedBytes` to `NoctilucentPassStats`.
   - `pass.ts`: exported `NOCTILUCENT_CLOUDS_SHADER_F16_WGSL`; added `#initToken`-guarded async-to-sync + `shader-f16 -> f32` fallback; moved `shared`/`sharedPipe`/standalone guards BEFORE `packNoctilucentCloudsInto` & `writeBuffer`; wired `wrapNoctilucentCloudsAbsS` + `reducedMotion` `lightAtInto` freeze; added zero-alloc bit-exact `Uint32Array` uniform dedup (`lastUploadedBytes === 0` steady state).
3. **`packages/render/src/airglow-limb/` (`?flags=airglow-limb`, order `352`):**
   - `airglow-limb.wgsl`: switched both VS clip-rejects (`inactive` and `rawY0 >= rawY1`) from `vec4<f32>(2.0, 2.0, 2.0, 1.0)` to `vec4<f32>(2.0, 2.0, 0.0, 1.0)`; upgraded `strength` and `dirLen2` guards to Metal-3 ordered finite bounds; sanitized `ag.greenCol.rgb` and `ag.amberCol.rgb` before `ag_vec3` (`f16`) casts; replaced per-channel `min(...)` with hue-preserving `clampAirglowLimbHdr` (`maxHdr / max(peak, 1e-6)`).
   - `model.ts`: exported overflow-safe `wrapAirglowLimbAbsS`; normalized trimmed lowercase `wrecked`; froze `lightAtInto` time under `reducedMotion`.
   - `pass.ts`: added `#initToken`-guarded async-to-sync + `shader-f16 -> f32` fallback + post-`createBuffer` abort guard; moved `!this.#layout` into top `encode()` guard BEFORE packing/`writeBuffer`; added zero-alloc bit-exact `Uint32Array` uniform dedup (`lastUploadedBytes === 0` steady state).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/nacreous-clouds/ packages/render/src/noctilucent-clouds/ packages/render/src/airglow-limb/`: **14 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/{nacreous-clouds,noctilucent-clouds,airglow-limb}/pass.test.ts src/frame/passes.test.ts`): **4/4 files, 24/24 PASS (`1.51 s`)**
  - `nacreous-clouds` warm CPU `packNacreousCloudsInto`: `1046.0 ns/frame` (`0.00105 ms`, budget `0.05 ms`)
  - `airglow-limb` warm CPU `packAirglowLimbInto`: `837.7 ns/frame` (`0.00084 ms`, budget `0.05 ms`)
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/{nacreous-clouds,noctilucent-clouds,airglow-limb}/pass.browser.test.ts`): **3/3 files, 6/6 PASS (`2.22 s`, `0` GPU validation errors, `f16=true`, `sw=false`, `lastUploadedBytes === 0` steady state)**
  - `gpu.noctilucent-clouds` 1080p high (`calls=1`): `p50 = 0.1885 ms`, `p95 = 0.1885 ms`
  - `nacreous-clouds` 1080p high: `0.0177 ms/frame` warm CPU encode
  - `airglow-limb` 1080p high: `0.0187 ms/frame` warm CPU encode

## Left Unfinished

- None.

# perf(render): Apple Metal 3 `shader-f16` expansion in `sky/sky.wgsl` & `horizon-skirt/skirt.wgsl` (`Refs #736`)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon-high]` (`render-post`)
- **Branch:** `antigravity/perf-736-sky-and-skirt-metal3-f16`
- **Scope (`owns`):**
  - `packages/render/src/sky/sky.wgsl`
  - `packages/render/src/sky/guards.test.ts`
  - `packages/render/src/horizon-skirt/skirt.wgsl`
  - `packages/render/src/horizon-skirt/pass.test.ts`
  - `docs/log/2026-12-10-perf-736-sky-and-skirt-metal3-f16.md`

## Summary

Expanded hardware `shader-f16` (`f16` on Apple Metal 3, `f32` fallback otherwise) across the remaining `f32` fragment lighting, atmosphere, and prepass hot paths in `sky.wgsl` and `skirt.wgsl` while keeping ray-cylinder intersections, orbital/sun angles, world/camera positions, and depth strictly in `f32`:

1. **`packages/render/src/sky/sky.wgsl` (`alias hf = f32 -> f16` via `buildSkyShaderWgsl`):**
   - Converted `limbDarkening(rNorm: hf) -> hf` and inner-ring `hitNLocal` slope normalization (`dot(hitNRaw, hitNRaw) >= 1.0`, FTZ-safe) to `hf`/`vec3<hf>`.
   - Added local `skyFarAtmosphereH(tau2, tintH, starColH, farLit)` matching `sky/atmosphere.ts:skyFarAtmosphere` in `hf`/`vec3<hf>` (keeping `exp(-t)` / `exp(-t * 0.65)` in `f32` ahead of `hf` cast), removing `vec3<f32>` <-> `vec3<hf>` round-trips and redundant `sanitizeSkyF16Rgb` on arch/wall pixels without changing `SKY_ATMOS_WGSL`'s shared signature.
   - Kept Section 6 near flat-slab atmosphere & final compositing (`finalColH`, `T1H`, FTZ-safe `sqrtT1`/`t075`, `sunForward`, `wAmt`, `limbBand`, `nearAirSafe`, `glare` composite) in `vec3<hf>` with bounded `<= 2048.0` / `<= 512.0` clamps so bright solar discs never overflow `f16`, casting once into `skyHdrClamp(vec3<f32>(finalColH))`.
2. **`packages/render/src/horizon-skirt/skirt.wgsl` (`alias skf16/skvec3 -> f16/vec3<f16>` via `buildOverviewSkirtShaderWgsl`):**
   - Added FTZ-safe `skirtOctEncodeH(n: skvec3) -> vec2<skf16>` (`skf16(1e-4)` guard) and `skirtWorldNormalFromSlopesH(...)` (`dot >= 1.0` + `skf16(1e-4)` guard) for `fsPrepass` and `fs`.
   - Converted `fs` material albedo, relief lift, sun/sky-bounce lighting (`sunColLitH <= 1024`), night fill, Schlick Fresnel (`ndotvH`/`omvH`/`fresnelH`), sky reflection blend, and ocean water compositing to `skf16`/`skvec3` while keeping `in.camRelPos`/`dist2`/`V`, `horizonLift` (`log2(max(omr, 1e-6))`), `H`, and GGX `a`/`a2`/`denom`/`ggxD` strictly in `f32` and casting once into `skirtClampHdr(vec3<f32>(colourH))`.
3. **Unit Tests:**
   - Added `sky/guards.test.ts` WGSL + IEEE/FTZ binary16 parity test (`limbDarkening` `< 0.002`, `skyFarAtmosphereH` `< 0.002` + overflow bound `< 512`, `t075` `< 0.003`).
   - Added `horizon-skirt/pass.test.ts` WGSL + IEEE/FTZ binary16 parity test (`skirtOctEncodeH` `< 0.002`, Schlick Fresnel `< 0.003`, worst-case radiance `< 8192`).

## Verification

- **Off-GPU checks:**
  - `biome check packages/render/src/sky/guards.test.ts packages/render/src/horizon-skirt/pass.test.ts`: `0` issues.
  - `tsc -p packages/render/tsconfig.json --noEmit`: `0` errors.
  - `vitest run --root packages/render --project node --repeats 10 src/sky/guards.test.ts src/sky/lifecycle.test.ts src/horizon-skirt/pass.test.ts src/horizon-skirt/geometry.test.ts`: **`4/4` files, `45/45` tests x10 PASS (`1.78 s`)**.
  - `vitest run --root packages/render --project node`: **`294/294` files, `2043/2043` tests PASS (`6.97 s`)**.
  - `node tools/check/src/cli.ts`: **`17/17` repo checks PASS**.
- **Real Apple Metal 3 browser tests + paired `pnpm bench` + full `pnpm check`:** Pending `[gpu-lock]` slot.

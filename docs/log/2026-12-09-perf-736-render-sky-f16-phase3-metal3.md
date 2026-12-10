# Perf Phase 3 (Metal 3) — `SkyPass` (`shader-f16` + `SKY_IS_CAPPED`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-post`)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-sky-f16-phase3-metal3`
- **Scope (`owns`):** `packages/render/src/sky/{sky.wgsl,pass.ts,guards.test.ts}` and `docs/log/2026-12-09-perf-736-render-sky-f16-phase3-metal3.md` (`0` edits to shared `atmosphere.ts`, `oneill.ts`, `artificial/*`, `index.ts`, `public.ts`, `packages/core`, lockfile, workflows).

## What changed

1. **Conditional `shader-f16` (`packages/render/src/sky/sky.wgsl`, `packages/render/src/sky/pass.ts`):**
   - Added `alias hf = f32;` in `sky.wgsl` and exported `buildSkyShaderWgsl(useF16 = false): string` (preserving `SKY_SHADER_WGSL = buildSkyShaderWgsl(false)` as the `f32` fallback).
   - `SkyPass.init()` detects `device.features?.has('shader-f16')`: when present, prepends `enable f16;` and sets `alias hf = f16;` via `buildSkyShaderWgsl(true)`.
   - Moved color/lighting/material/shading math (`vnoise2` cubic blend, `starLayer` color/tint output, `evalStarfield` composite, rim wall & outer hull shading, ring arch albedo/diffuse/water Fresnel+specular, `farAtmos` blend, star disc/corona/diamond/glare color, and near atmosphere scattering) into `hf` while keeping **ray directions, cylinder/rim/plate intersections, `tau1`/`tau2`/`T1`/`hMix`, `cosStar`/`ang`/`starDiscCov`, and `starLayer` lattice jitter/distance** strictly in `f32`.
   - Rejected moving `starLayer` cell jitter/distance (`p - cellF`, `delta`, `dist2`) to `f16` after Metal 3 R3 ablation showed both pinpoint star position shifts (`gt1Lsb = 12..78`, `maxAbs = 0.039063`) and `+32%` speed regressions.
2. **`SKY_IS_CAPPED` specialization override (`packages/render/src/sky/sky.wgsl`, `packages/render/src/sky/pass.ts`):**
   - Added `override SKY_IS_CAPPED: bool = false;` and `let isCapped = SKY_IS_CAPPED && wallOverR < -0.5;`, tracked `#initIsCapped = isCappedCylinder(ring)` and bit 6 in `#specPipes` so open rings (`ends !== 'caps'`) dead-code-eliminate `shadeOneillEndCap` (`-2.90%` standalone on `highAlt`), while O'Neill capped rings (`wallOverR < -0.5`) pass `SKY_IS_CAPPED: 1`.
3. **Tests (`packages/render/src/sky/guards.test.ts`):**
   - Added unit assertions for `buildSkyShaderWgsl(false)` vs `buildSkyShaderWgsl(true)`, `starLayer` `f32` lattice preservation, `shader-f16` device feature detection, and `SKY_IS_CAPPED` specialization on open vs closed (`island-three`) rings.

## Real Apple Metal 3 ABBA & `rgba16float` Parity (`verify-sky-final.mjs`, `n = 24`, `origin/main` vs `HEAD`)

Measured on Apple Metal 3 (`hasF16: true`, `gpuErrors: []`, `pageErrors: []`, 2 batched `encode()` draws inside `sharedColorPass` per sample):

| Scene | `origin/main` (`f32`) | `HEAD` (`f16` + `SKY_IS_CAPPED`) | Med delta | Paired delta | `bitDiffs` | `gt1e3` | `gt1Lsb` (`> 1/255`) | `maxAbs` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `noon_great_1440` (`2560x1440`) | `0.2856 ms` | `0.2770 ms` | **-3.00%** | **-4.14%** | `1,841,795` | `3` | `0` | `0.001953` |
| `eclipse_great_1440` (`2560x1440`) | `0.4570 ms` | `0.4469 ms` | **-2.21%** | **-1.78%** | `5,514,302` | `51` | `0` | `0.003906` |
| `sunset_orbital_1440` (`2560x1440`) | `0.1960 ms` | `0.1895 ms` | **-3.35%** | **-4.01%** | `1,814,240` | `0` | `0` | `0.000977` |
| `night_stars_1440` (`2560x1440`) | `0.5845 ms` | `0.5444 ms` | **-6.86%** | **-5.03%** | `5,583,996` | `39` | `0` | `0.001953` |
| `high_alt_1440` (`2560x1440`) | `0.3608 ms` | `0.3466 ms` | **-3.92%** | **-3.88%** | `3,002,570` | `22` | `0` | `0.001953` |
| `island_three_cap_1440` (`2560x1440`) | `0.6403 ms` | `0.6600 ms` | `+3.07%` | **-5.29%** | `6,538,803` | `31,827` | `0` | `0.003906` |
| `noon_great_1080` (`1920x1080`) | `0.1056 ms` | `0.1019 ms` | **-3.51%** | **-3.73%** | `1,034,210` | `1` | `0` | `0.001953` |

- **SwiftShader (`--swift`, `7/7` scenes including `island_three_cap_1440`):** `bitDiffs = 0`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0`.

## Checks

- `pnpm exec biome check packages/render/src/sky/ docs/log/2026-12-09-perf-736-render-sky-f16-phase3-metal3.md`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/sky/` (`9/9` files, `57/57` PASS)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky/pass.browser.test.ts` (`1/1` file, `11/11` PASS, `CPU=0.041 ms`)
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web run build`

## Post-`#2517` Rebase Note (`origin/main` w/ Option B Banded Cylinders)

- Preserved `#2517` (`encodeOneillWallSentinel`, `bandPairs`, `evalOneillWindowBand`, `intersectExternalSolarMirror`) alongside `SKY_IS_CAPPED` (`SKY_IS_CAPPED && wallOverR < -0.5`) so `SKY_IS_CAPPED: 1` specializes both Option A (`ends: 'caps', bands: 1`) and Option B (`ends: 'caps', bands: 6`).
- Cast `vec3<f32>(surfaceCol)` / `surfaceCol = vec3<hf>(winEval.col)` cleanly at the `evalOneillWindowBand` boundary so `evalOneillWindowBand` stays pure `f32` under `enable f16; alias hf = f16;`.
- Metal 3 `rgba16float` parity (`verify-sky-2517-parity.mts`, `hasF16: true`, `gpuErrors: []`): `open_great_noon` `maxAbs = 0.001465`, `island_three_optA` `maxAbs = 0.003906`, `island_three_banded_optB` `maxAbs = 0.004883` (`1` `f16` ULP at HDR mirror highlights).

# Session Log: Metal 3 Audit & WGSL Optimization — WorldMarkings, Inscriptions & TerminatorWeather (#736)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-flash-next]` (`render-terrain`)
- **Branch:** `antigravity/perf-736-markings-inscriptions-terminator` (rebased cleanly onto `origin/main@8a715c5f`; Metal 3 measurements taken before zero-overlap rebase from `f22105e5`)
- **Issue:** `Refs #736` (also fixes OBB back-face culling handedness in `InscriptionPass`)
- **Owned files touched (`9` total):**
  - `packages/render/src/world-markings/decal.wgsl`
  - `packages/render/src/world-markings/pass.ts`
  - `packages/render/src/world-markings/pass.test.ts`
  - `packages/render/src/inscriptions/inscriptions.wgsl`
  - `packages/render/src/inscriptions/pass.ts`
  - `packages/render/src/inscriptions/inscriptions.test.ts`
  - `packages/render/src/weather-terminator/weather-terminator.wgsl`
  - `packages/render/src/weather-terminator/pass.test.ts`
  - `docs/log/2026-12-09-perf-736-markings-inscriptions-terminator.md`
  - (`packages/render/src/weather-terminator/pass.ts` left unchanged relative to `origin/main` so uniform bindings remain `GPUShaderStage.FRAGMENT`.)

## Summary of Changes

### 1. `WorldMarkingsPass` (`packages/render/src/world-markings/{decal.wgsl,pass.ts,pass.test.ts}`)
- **Early-Z depth rejection (`pass.ts`):** Added `SCENE_DEPTH_FORMAT` and reusable `#depthAttachment` (`depthReadOnly: true`, `depthStencil: { format: SCENE_DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal' }`), matching OBB back-face rasterization so sky and occluded fragments reject before invoking the fragment shader; `#depthAttachment.view` is cleared in `finally` and `destroy()`.
- **Corner LUT & VS hoisting (`decal.wgsl`):** Replaced the 36-case switch with a compact `CUBE_CORNERS` lookup array and hoisted per-instance constants into `VsOut` (`lightInvExtent` packing `sunVis`, `blockSky`, `invR`, `invD`; `seedTile` packing `seedShift`, `tileCol`, `tileRow`).
- **Fragment fast paths (`decal.wgsl`):** Added squared distance pre-check (`camDistSq`) to skip `sqrt` + `smoothstep` within `fadeStart`, skipped depth-fade computation when `abs(lz) <= 0.72`, and gated `emissiveShelter` luminance/smoothstep work behind `if (dot(d.emissiveShelter.rgb, d.emissiveShelter.rgb) > 0.0)`.
- **Tests (`pass.test.ts`):** Added assertions for `lightInvExtent`, the emissive early-out gate, and `#depthAttachment` (`depthReadOnly: true`, plus clearing `view` even when encoding throws).

### 2. `InscriptionPass` (`packages/render/src/inscriptions/{inscriptions.wgsl,pass.ts,inscriptions.test.ts}`)
- **Back-face OBB winding fix (`pass.ts`):** Fixed a handedness mismatch between `world-markings/pass.ts` (`cross(tangent, normal)`, `det = -1`, back faces = `'front'`) and `inscriptions/batch.ts` (`cross(normal, tangent)`, `det = +1`, back faces = `'back'`). Previously `cullMode: 'front'` rendered front OBB faces that failed `depthCompare: 'less-equal'`; switching `inscriptions/pass.ts` to `cullMode: 'back'` restores OBB back-face rasterization cleanly.
- **Early-Z depth rejection (`pass.ts`):** Added `SCENE_DEPTH_FORMAT` and reusable `#depthAttachment` (`depthReadOnly: true`, `depthCompare: 'less-equal'`), cleared in `finally` and `destroy()`.
- **VS & fragment optimizations (`inscriptions.wgsl`):** Kept `VsOut` lean (`2` slots: `instanceIdx`, `ringLight`), replaced the 36-case vertex switch with `CUBE_CORNERS`, added `camDistSq` distance fade skip, replaced integer `/ 6u` / `% 6u` with `(slot * 43u) >> 8u` and `slot - row * 6u`, and gated `hash21` weathering (`if (d.glyphMeta.z > 0.0)`) and pulse `sin` (`if (d.glyphMeta.w != 0.0)`).
- **Tests (`inscriptions.test.ts`):** Added assertions for `#depthAttachment` (`depthReadOnly: true` and `view` cleared on throw), `CUBE_CORNERS`, and `slot * 43u`.

### 3. `TerminatorWeatherPass` (`packages/render/src/weather-terminator/{weather-terminator.wgsl,pass.test.ts}`)
- **Noise & lattice factoring (`weather-terminator.wgsl`):** Split `twHashFinal` and factored the 2D lattice value noise into `twValueNoise2` sharing row-hash work (`hx0`, `hx1`, `hy0`, `hy1`, `saltMul`).
- **Cheap math & conditional gating (`weather-terminator.wgsl`):** Replaced normalized ray `length` + division with `inverseSqrt`, gated mist computation under `if (mistScale > 1e-5 && dist > 2.0)`, gated `gustStreak` under `if (phaseSign < 0.0 && gustLevel > 1e-4)`, and gated dew sparkle specular/`sqrt`/`exp` work behind `if (sparkleHash > 0.92)`.
- **Zero varying overhead (`pass.ts`, `weather-terminator.wgsl`):** Kept uniform bindings on `GPUShaderStage.FRAGMENT` with `@builtin(position)`-only `VsOut` (`0` user varyings).
- **Tests (`pass.test.ts`):** Updated WGSL assertions for `twHashFinal` and the gated mist, gust streak, and dew sparkle paths.

## Key Learnings (Apple Metal 3 Hardware)
- **VS -> FS varying bloat hurts Metal 3 fragment throughput:** Calibrated `1440p` Metal 3 ablation (`n = 20`) showed that stuffing extra `@interpolate(flat)` scalars into `VsOut` (`6` slots / `19` scalars in `Inscriptions`, `+2.57%`, `0.472 -> 0.486 ms`; `2` slots in fullscreen `TerminatorWeather` Dusk, `+0.59%`) degraded fragment performance compared to keeping lean `VsOut` structs (`2` slots in `Inscriptions`; `0` varyings in `TerminatorWeather`: `-4.61%` Dawn, `-0.66%` Dusk).
- **Handedness must be checked before choosing OBB `cullMode`:** `world-markings` (`det = -1`) and `inscriptions` (`det = +1`) build opposite-handed tangent frames, so identical `cullMode: 'front'` produced opposite face culling.

## Measurements (Apple Metal 3, Headless Chromium WebGPU)

All Metal 3 probes ran via Playwright Chromium WebGPU (`adapter: metal-3`, `hasTs: true`, `0` validation errors, `0` page errors).

### A. Calibrated Intra-Frame ABBA Comparison (`origin/main` vs branch, `n = 24`)

| Metric | `1080p` Base | `1080p` Current | `1080p` Paired Delta | `1440p` Base | `1440p` Current | `1440p` Paired Delta |
| --- | --- | --- | --- | --- | --- | --- |
| Calibration (`Base` vs `Base`) | `0.446764 ms` | `0.450744 ms` | `+0.001021 ms` (`+0.23%`) | `0.450925 ms` | `0.451736 ms` | `-0.001959 ms` (`-0.43%`) |
| `WorldMarkings NR` (32 OBB) | `0.270008 ms` | `0.263176 ms` | `-0.010667 ms` (`-3.95%`) | `0.427029 ms` | `0.411008 ms` | `-0.017520 ms` (`-4.10%`) |
| `WorldMarkings depthGrad` (32 OBB) | `0.307361 ms` | `0.297986 ms` | `-0.010770 ms` (`-3.50%`) | `0.516152 ms` | `0.499173 ms` | `-0.017292 ms` (`-3.35%`) |
| `Inscriptions` (32 OBB) | `0.256031 ms` | `0.248864 ms` | `-0.007938 ms` (`-3.10%`) | `0.425550 ms` | `0.411987 ms` | `-0.018604 ms` (`-4.37%`) |
| `TerminatorWeather dawn` | `0.312011 ms` | `0.297408 ms` | `-0.014250 ms` (`-4.57%`) | `0.549650 ms` | `0.524693 ms` | `-0.024333 ms` (`-4.43%`) |
| `TerminatorWeather dusk` | `0.335907 ms` | `0.334365 ms` | `-0.001646 ms` (`-0.49%`) | `0.593940 ms` | `0.591336 ms` | `-0.003709 ms` (`-0.62%`) |

### B. Standalone Pass Probe (`probe-wm-insc-wt-metal3.ts`, `n = 24`)

- **Baseline `origin/main` (`p50`):** Null color load/store `0.0435 ms` (`1080p`) / `0.0551 ms` (`1440p`); `WorldMarkings NR` `0.197 ms` / `0.203 ms`; `WorldMarkings depthGrad` `0.187 ms` / `0.240 ms`; `Inscriptions` `0.152 ms` / `0.194 ms`; `TerminatorWeather` dawn `0.185 ms` / `0.243 ms` (`coalesced dawn` `0.150 ms` / `0.259 ms`), dusk `0.177 ms` / `0.243 ms`; CPU `encode()` `WorldMarkings = 15.50 us`, `Inscriptions = 10.50 us`, `TerminatorWeather = 1.50 us`.
- **Post-optimization standalone (`p50` / `p95`):**
  - `1080p`: Null `0.04025 / 0.04783 ms`; `WorldMarkings NR` `0.13254 / 0.28017 ms`; `WorldMarkings depthGrad` `0.13342 / 0.17842 ms`; `Inscriptions` `0.10691 / 0.11757 ms`; `TerminatorWeather dawn+dew` `0.12107 / 0.13374 ms`; `TerminatorWeather dusk+gust` `0.14703 / 0.14819 ms`; `TerminatorWeather dawn (coalesced sharedColor)` `0.13283 / 0.24053 ms`.
  - `1440p`: Null `0.05533 / 0.07070 ms`; `WorldMarkings NR` `0.17748 / 0.21764 ms`; `WorldMarkings depthGrad` `0.20485 / 0.32867 ms`; `Inscriptions` `0.17149 / 0.25136 ms`; `TerminatorWeather dawn+dew` `0.21107 / 0.27848 ms`; `TerminatorWeather dusk+gust` `0.25782 / 0.36460 ms`; `TerminatorWeather dawn (coalesced sharedColor)` `0.23999 / 0.42039 ms`.
  - CPU `encode()` (`probe-wm-insc-wt-metal3.ts`): `wmCpuUs = 25`, `inscCpuUs = 15`, `twCpuUs = 2.5`.

### C. Pixel Parity (`rgba16float`, `960x540` = `518,400` pixels)
- `WorldMarkings NR`: `bitDiffs = 0`, `diffGt1e3 = 0`, `maxAbsDiff = 0`, `nonFinite = 0`.
- `WorldMarkings depthGrad`: `bitDiffs = 0`, `diffGt1e3 = 0`, `maxAbsDiff = 0`, `nonFinite = 0`.
- `Inscriptions`: `bitDiffs = 0`, `diffGt1e3 = 0`, `maxAbsDiff = 0`, `nonFinite = 0` (and `chromium-isolated` browser test `diffGt1e3 = 0 / 518,400`, `maxAbsDiff = 6.10e-5`).
- `TerminatorWeather dawn`: `bitDiffs = 1`, `diffGt1e3 = 0`, `maxAbsDiff = 0.0001220703125`, `nonFinite = 0`.
- `TerminatorWeather dusk`: `bitDiffs = 1`, `diffGt1e3 = 0`, `maxAbsDiff = 0.0001220703125`, `nonFinite = 0`.

## Checks
- `pnpm --filter @arcward/render exec vitest --project chromium-isolated run src/world-markings/pass.browser.test.ts src/inscriptions/pass.browser.test.ts src/weather-terminator/pass.browser.test.ts`: `3/3` files (`8/8` tests) PASS in `2.50s` (`world-markings`: `1280x720 hifi p50=0.059ms`, `1920x1080 hifi p50=0.085ms`, `1280x720 m1 p50=0.081ms`, `1920x1080 m1 p50=0.109ms`; `inscriptions`: `1080p p50=0.0417ms`, `1440p p50=0.0694ms`; `weather-terminator`: `warm frame CPU best=0.150ms`).
- `pnpm --filter @arcward/render exec vitest --project node run`: `130/130` files (`861/861` tests) PASS in `6.71s`.
- `pnpm exec biome check` (changed TS/test files): PASS (`0` fixes).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm turbo run typecheck lint --affected`: `20/20` tasks PASS in `2.307s`.
- `pnpm --filter @arcward/web run build`: built in `1.16s`.

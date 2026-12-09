# `render-sky` Session Log — `perf-736-render-sky-delighters-phase2-metal3`

- **Date:** 2026-12-09
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-sky` worker)
- **Branch:** `antigravity/perf-736-render-sky-delighters-phase2-metal3` (`Refs #736, #2280`)
- **Scope (`owns`):** `packages/render/src/sky-delighters/{delighters.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` and `docs/log/2026-12-09-perf-736-render-sky-delighters-phase2-metal3.md`

## Root-Cause Metal 3 Profiling (`SkyDelightersPass`)

Using an isolated Vite + Playwright Chromium (`--channel=chromium`, `--enable-unsafe-webgpu`, `--enable-dawn-features=disable_timestamp_query_quantization`) harness on real Apple Metal 3 with paired slot-alternating ABBA timestamp queries (`n=16` pairs, 6-draw batches) plus `rgba16float` readback:

1. `delighters.wgsl` previously executed a 4-way dynamic dispatch (`if (kind == ...)` across `evalSisterQuad`, `evalMeteorQuad`, `evalStormQuad`, `evalCoronaQuad`) inside a single uber-pipeline, forcing Metal 3 to allocate live registers across all 4 quad evaluators even when only 1–2 kinds were active (or inflating multi-kind mixed frames to `~0.58 ms` at `1440p` / `~0.34 ms` at `1080p`).
2. Per-quad invariants (`cross(center, e1)`, `cos(phase)`/`sin(phase)` for sisters, `cross(startDir, tanDir)`, `1/arcLen`, `tailStart`, `1/(uHead - tailStart)` for meteors, and `jewelDir`, `1/alpha` for corona) were recomputed on every fragment instead of once per vertex in `@interpolate(flat)` outputs.
3. `evalSisterQuad` evaluated `atan2` + `cos(theta - phase)` per hairline fragment; `evalMeteorQuad` evaluated `cos(angClamped)` / `sin(angClamped)` + `length(dir - closest)` + redundant `length(headVec)` per fragment; `evalStormQuad` evaluated `exp(-ang2 * q.c.x)` even when `ang2 * q.c.x >= ln(1000)`; `evalCoronaQuad` evaluated `outerHalo` `exp()` inside `rNorm <= 0.82`; and `archCoverage` kept the exterior `cCyl < 0.0` branch live for interior ring cameras.

## Changes Implemented

1. **`packages/render/src/sky-delighters/delighters.wgsl`:**
   - Added `override SD_KIND: u32 = 4u` (`0u..3u` per-kind specialization, `4u` baseline generic fallback) and `override SD_ARCH_INSIDE: bool = false` (omits the `cCyl < 0.0` `tNear` check when `cCyl >= 0.0`).
   - Added `@interpolate(flat) flatA: vec4<f32>` and `@interpolate(flat) flatB: vec4<f32>` in `VOut` and hoisted per-quad trig, normal-axis cross products, `jewelDir`, and reciprocals into `vs`.
   - `evalSisterQuad`: replaced per-pixel `atan2` + `cos` with exact unit dot product `(lx * flatA.w + ey * flatB.x) / max(rEll, 1e-7)`.
   - `evalMeteorQuad`: replaced `1 - r2` and per-pixel `cos`/`sin`/`closest` with cancellation-free `offPlane = dot(dir, flatA.xyz)` and `perp2 = select(2.0 * offPlane2 / (1.0 + r), headD2, sNorm >= uHead)`, skipped tail `core` when `sNorm <= tailStart`, and used `headD2` directly without `length()`.
   - `evalStormQuad`: added exact `xGlow >= 6.9077553` (`ln(1000)`) cutoff before `exp(-xGlow)`.
   - `evalCoronaQuad`: gated `outerHalo` `exp()` on `rNorm > 0.82`.
2. **`packages/render/src/sky-delighters/pass.ts`:**
   - Added pre-allocated 6-slot lazy async specialization cache (`#specPipes`, `#specPending`, `SPEC_SLOT_COUNT = 6`), `#segFirst`/`#segCount`, shared `#module`/`#pipelineLayout`, and `COLOR_TARGETS`/`DEPTH_STENCIL_STATE` (`0` steady-state per-frame `encode()` heap allocations).
   - Preserved single generic pipeline compilation on `init()`, coalesced fallback/same-pipeline contiguous segments on frame 1, switched cleanly to specialized per-kind draws inside the same render pass once compiled, and fenced/reset all async state in `destroy()`.
3. **`packages/render/src/sky-delighters/pass.test.ts` & `pass.browser.test.ts`:**
   - Added Node unit tests pinning `SD_KIND`/`SD_ARCH_INSIDE`, `flatA`/`flatB`, `xGlow >= 6.9077553`, `offPlane`, `cosThetaDiff`, lazy specialization caching, exterior `cCyl < 0` (`h = -2R`) handling, and `destroy()` cancellation.
   - Updated multi-kind `pass.browser.test.ts` draw count bounds (`>= 1` and `<= 4`) for per-kind specialized batching.

## Rejected Variants (Ablation Findings)

- **`shader-f16` on fragment output / blending (`V3_f16`):** Rejected after Round 1 Metal 3 ablation showed `4,496`–`19,241` `gt1Lsb` HDR diffs (`14,282` `gt1e3`, `maxAbs = 0.003906`) for minimal (`~1%`) delta over pure `f32` specialization.
- **Mask-only uber specialization (`V2_spec`, `SD_HAS_*` all true on `mixed_all`):** Rejected for multi-kind scenes after `mixed_all_1440p` regressed `+0.66%` (`+32 B` flat varyings over a multi-evaluator uber shader); per-kind `SD_KIND` grouped draws inside one pass eliminated the bloat (`-10.71%` on `mixed_all_1440p` in R2).

## Measured Results on Apple Metal 3 (`origin/main` vs `HEAD`)

Final verification (`verify-delighters-final.mts`, `gpuErrors: []`, `n=16` ABBA pairs):

| Scene | `origin/main` (ms) | `HEAD` (ms) | Delta | `selfCheck` | `gt1Lsb` (`maxAbs`) |
| --- | --- | --- | --- | --- | --- |
| `sister_1440p` (2 quads) | `0.1288` | `0.1149` | `-10.81%` *(R2 `-12.54%`)* | `-0.33%` (R2) | `0` (`0.0004883`) |
| `meteors_1440p` (3 quads) | `0.1364` | `0.1270` | `-6.92%` | `-0.93%` | `0` (`0.0004883`) |
| `storm_1440p` (2 quads) | `0.2022` | `0.1797` | `-11.13%` | `-0.66%` | `0` (`0.0009766`) |
| `corona_1440p` (1 quad) | `0.1370` | `0.1232` | `-10.07%` | `+0.93%` | `0` (`0.001953`) |
| `mixed_all_1440p` (8 quads) | `0.5477` | `0.5210` | `-4.87%` *(R2 `-10.71%`)* | `+0.20%` | `0` (`0.001953`) |
| `mixed_all_1080p` (8 quads) | `0.3339` | `0.2975` | `-10.90%` | `+0.28%` | `0` (`0.001953`) |

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-delighters/`: `1/1` file (`3/3` tests) PASS (`376ms`, warm CPU `0.110 ms`) on Metal 3.
- `pnpm exec biome check packages/render/src/sky-delighters/ docs/log/2026-12-09-perf-736-render-sky-delighters-phase2-metal3.md`: PASS (`0` errors/warnings).
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-delighters/`: `3/3` files (`19/19` tests) PASS.
- `pnpm --filter @arcward/render run typecheck`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web run build`: PASS.

## Post-Rebase Verification (`origin/main` `a60ec817` w/ `#2473` Eclipse Diamond Ring)

- **Agent:** `[antigravity hydrogen-l-tf-high]` (`ui-craft` worker)
- Rebased cleanly onto `origin/main` (`a60ec817`), integrating `#2473` (`feat-sky-delighters-eclipse-diamond-ring`: `dayFractionAt`, `eclipseEdgeSignFromDayFraction`, `eclipseEdgeSign` override, `q.c.w` `diamondFlare`, `penumbraArc`/`penumbraRim`, `burntBloom`/`diffraction` spikes, and warm chromospheric tints) with `8d5003ba` (`SD_KIND`/`SD_ARCH_INSIDE` overrides, `flatA`/`flatB` hoisting including `jewelDir`/`invAlpha`, `outerHalo > 0.001` streamer branch, 6-slot lazy `#specPipes` cache, and both `#2473` + Phase 2 tests).

### Post-Rebase Apple Metal 3 ABBA & `rgba16float` Parity (`origin/main` `a60ec817` vs `HEAD`)

Measured with `verify-sky-delighters-rebased.mts` (`n=20` ABBA pairs, `4`-draw batch, `hasTs: true`):

| Scene | `origin/main` (ms) | `HEAD` (ms) | Delta | `gt1Lsb` (`gt1e3Rel`) | `maxAbs` (`maxRel`) |
| --- | --- | --- | --- | --- | --- |
| `self_check_corona_1440p` (A vs A) | `0.0191` | `0.0187` | `-2.39%` *(0 diff)* | `0` (`0`) | `0` (`0`) |
| `corona_diamond_ingress_1440p` (1 quad) | `0.0372` | `0.0346` | `-6.93%` | `3` (`0`) | `0.000977` (`0.000977`) |
| `corona_diamond_egress_1440p` (1 quad) | `0.0185` | `0.0170` | `-8.26%` | `3` (`3`) | `0.011719` (`0.007324`) |
| `sister_1440p` (1 quad) | `0.0097` | `0.0097` | `+0.22%` | `7` (`0`) | `0.000244` (`0.000244`) |
| `meteors_1440p` (1 quad) | `0.0122` | `0.0120` | `-2.29%` | `0` (`0`) | `0.000488` (`0.000488`) |
| `mixed_all_1440p` (2 quads) | `0.0167` | `0.0153` | `-8.70%` | `4` (`0`) | `0.000244` (`0.000244`) |
| `mixed_all_1080p` (2 quads) | `0.2925` | `0.2058` | `-29.62%` | `0` (`0`) | `0.000244` (`0.000244`) |

- SwiftShader (`--swift`, `6/6` scenes): `corona_diamond_ingress_1440p`, `corona_diamond_egress_1440p`, `sister_1440p`, `meteors_1440p`, and `mixed_all_1440p` all had `0` `gt1Lsb` (`0` `gt1e3Rel`, `maxAbs <= 0.000061`); `mixed_all_1080p` had `gt1Lsb=3` (`gt1e3Rel=2`, `maxRel=0.00196` at HDR jewel core from vertex-hoisted `jewelDir`/`invAlpha` and polynomial `cos5`).

### Post-Rebase Checks

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-delighters/pass.browser.test.ts`: `1/1` file (`4/4` tests) PASS (`1.40s`, warm frame CPU `0.120 ms`) on Apple Metal 3.
- `pnpm exec biome check packages/render/src/sky-delighters/ docs/log/2026-12-09-perf-736-render-sky-delighters-phase2-metal3.md`: PASS.
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-delighters/`: `3/3` files (`21/21` tests) PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web run build`: PASS.

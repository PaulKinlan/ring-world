# Session Log: Phase-4 Metal 3 Optimization — `ThermalEaglesPass`, `OceanAlbatrossPass`, `RiverDragonfliesPass`, `SeaSmokePass` (Refs #736, #2280)

- **Date:** 2026-12-09
- **Agent / Tool:** Antigravity `render-sky`
- **Branch:** `antigravity/perf-736-render-eagles-albatross-dragonflies-smoke-metal3` (off `origin/main` `7e30ef12`)
- **Boundary:** Strictly edited `*.wgsl`, `pass.ts`, `pass.test.ts`, and this log (`0` edits to `placement.ts`, `packages/core`, `packages/render/src/index.ts`, or `pnpm-lock.yaml`).

## Summary of Changes

1. **`packages/render/src/thermal-eagles/thermal-eagles.wgsl` + `pass.test.ts`:**
   - Added VS early cull `if (distFade <= 0.005)` (`out.clipPos = vec4<f32>(0.0, 0.0, 2.0, 1.0)`).
   - Added lossless FS bounding gates for `bodyMask` (`ax < 0.176 && y > -0.48 && y < 0.72`), `tailMask` (`ax < 0.281 && y > -0.90 && y < -0.24`), and `wingMask` (`ax > 0.03 && y > -0.25 && y < 0.33`), gated `belowLead > 0.0 && aboveTrail > 0.0`, and restricted `cos(fingerPhase * 28.0)` primary-feather tip notches to `if (ax > 0.815)` (skipping `cos()` over inner wing pixels).
   - Retained transparent `discard;` (verified empirically over `nodisc`: R1 `1440p TE_cls` `-30.73%` vs `-22.78%`), guarded `rimGlow`/`covertBar` (`if (wingMask > 0.0)`) and `crownPatch` (`if (bodyMask > 0.0 && y > 0.32)`), and narrowed plumage/rim shading to `tef16`/`tevec3` while preserving pure-`f32` `THERMAL_EAGLES_SHADER_WGSL = buildThermalEaglesShaderWgsl(false)`.

2. **`packages/render/src/ocean-albatross/ocean-albatross.wgsl` + `pass.test.ts`:**
   - Added VS early cull `if (distFade <= 0.005)`.
   - Added lossless FS bounding gates (`bodyMask` `ax < 0.148 && y > -0.72 && y < 0.86`, `tailMask` `ax < 0.161 && y > -0.82 && y < -0.34`, `wingMask` `ax > 0.02 && ax < 0.99 && y > -0.17 && y < 0.41`) and `belowLead > 0.0 && aboveTrail > 0.0`.
   - Retained `discard;` (`keepdisc` beat `nodisc`: R1 `1080p OA_cls` `-20.92%` vs `-7.34%`). Fixed R1 `oaf16` wing-gradient parity drift (`99.9764%`, `gt=3480`) by keeping `chordFrac`/`mantleSlate`/`leadEdge` edges in `f32` (`if (wingMask > 0.0)`) while narrowing palette, rim, and premultiplied output math to `oaf16`/`oavec3`; preserved pure-`f32` `OCEAN_ALBATROSS_SHADER_WGSL = buildOceanAlbatrossShaderWgsl(false)`.

3. **`packages/render/src/river-dragonflies/river-dragonflies.wgsl` + `pass.ts` + `pass.test.ts`:**
   - Added VS early cull `if (distFade <= 0.005)`.
   - Added lossless FS bounding gates (`bodyMask` `ax < 0.121 && y > -0.92 && y < 0.62`, `headMask` `ax < 0.130 && y > 0.41 && y < 0.63`, plus diagonal wing strip checks `dFore < 0.135` and `dHind < 0.145`).
   - Retained `discard;` (`keepdisc` beat `nodisc`: R1 `1440p RD_cls` `-24.06%` vs `-13.56%`) and branchless `rdf16`/`rdvec3` coloration (`-24.06%` vs branched `-20.04%`); preserved pure-`f32` `RIVER_DRAGONFLIES_SHADER_WGSL = buildRiverDragonfliesShaderWgsl(false)`.
   - Hardened `river-dragonflies/pass.ts`: added `!ctx?.view || !ctx.frameUniforms` & standalone `!ctx.colorView || !ctx.depthView || typeof ctx.encoder?.beginRenderPass !== 'function'` guards in `encode()`, nested `try { pass?.end(); } finally { ... }` view cleanup, and `destroy()` `#colorAttachment.view`/`#depthAttachment.view` clearing (covered by new unit tests in `pass.test.ts`).

4. **`packages/render/src/sea-smoke/sea-smoke.wgsl` + `pass.test.ts`:**
   - Added VS `envPreScale <= 0.002` cull, `ssWrapTau()` phase wrapping into `[-pi, pi]`, and `@interpolate(flat)` hoisted varyings (`phases`, `mistInfo`, `glowInfo`, `puffPhases`) eliminating uniform/per-instance color, `lowSunWeight`, and mist lighting from `fsMain`.
   - Added `envScale <= 0.002` early-out BEFORE all 6 trig calls and `/ wA`, `/ wB` divisions, gated `baseSheet` to `v16 < ssf16(0.48)`, added `if (f32(filament) * envScale <= 0.002)` early-out BEFORE `puff1`/`puff2`, executed wrapped-phase steam trig (`sway`, `cA`, `cB`, `puff1`, `puff2`) in `ssf16`, and replaced `discard;` with `return vec4<f32>(0.0);` Early-Z no-op under `one`/`one-minus-src-alpha`; preserved pure-`f32` `SEA_SMOKE_SHADER_WGSL = buildSeaSmokeShaderWgsl(false)`.

## Hardware Apple Metal 3 Measurements (Live Worktree vs `origin/main` `7e30ef12`)

Measured in headless Chromium on Apple Metal 3 (`arch: metal-3, hasF16: true, gpuErrors: []`) using `loadOp: 'clear'` timestamp-query slots (`floorMs` subtracted, `QUADS = 6` quad-ABBA) and full-resolution `rgba16float` readback parity checks:

| Scenario | Res | `f16`/`f32` | Baseline -> Live (ms) | `netMed` | `p10` | `rgba16float` Parity (`<= 1e-3`) |
| --- | --- | --- | --- | --- | --- | --- |
| `TE_prod` (`n=96, lit=0.20%`, `K=24`) | `1440p` | `f16` | `0.0152 -> 0.0132` | `-13.23%` | `-13.20%` | `100.0000%` (`gt=0, max=0.00073, nans=0`) |
| `TE_prod` (`n=96, lit=0.20%`, `K=24`) | `1080p` | `f16` | `0.0025 -> 0.0021` | `-11.21%` | `-11.64%` | `100.0000%` (`gt=0, max=0.00073, nans=0`) |
| `TE_cls` (`n=96, lit=1.68%`, `K=24`) | `1440p` | `f16` | `0.0609 -> 0.0410` | `-31.81%` | `-32.91%` | `100.0000%` (`gt=0, max=0.00073, nans=0`) |
| `TE_cls` (`n=96, lit=1.67%`, `K=24`) | `1080p` | `f16` | `0.0387 -> 0.0261` | `-31.00%` | `-30.10%` | `100.0000%` (`gt=0, max=0.00073, nans=0`) |
| `TE_cls` (`K=24`) | `1440p` | `f32` | `0.0584 -> 0.0418` | `-19.20%` | `-33.27%` | `100.0000%` (`gt=0, max=0.00012, nans=0`) |
| `TE_cls` (`K=24`) | `1080p` | `f32` | `0.0395 -> 0.0283` | `-26.78%` | `-26.93%` | `100.0000%` (`gt=0, max=0.00012, nans=0`) |
| `OA_cls` (`n=80, lit=2.87%`, `K=24`) | `1440p` | `f16` | `0.0561 -> 0.0471` | `-23.37%` | `-21.80%` | `100.0000%` (`gt=0, max=0.00073, nans=0`) |
| `OA_cls` (`n=80, lit=2.87%`, `K=24`) | `1080p` | `f16` | `0.0608 -> 0.0506` | `-10.23%` | `+7.95%` | `100.0000%` (`gt=0, max=0.00073, nans=0`) |
| `OA_cls` (`K=24`) | `1440p` | `f32` | `0.0379 -> 0.0294` | `-19.57%` | `-21.31%` | `100.0000%` (`gt=0, max=0.00000, nans=0`) |
| `OA_cls` (`K=24`) | `1080p` | `f32` | `0.0596 -> 0.0473` | `-17.49%` | `-22.64%` | `100.0000%` (`gt=0, max=0.00000, nans=0`) |
| `RD_cls` (`n=144, lit=3.79%`, `K=24`) | `1440p` | `f16` | `0.0489 -> 0.0357` | `-25.45%` | `-29.66%` | `100.0000%` (`gt=0, max=0.00098, nans=0`) |
| `RD_cls` (`n=144, lit=3.79%`, `K=24`) | `1080p` | `f16` | `0.0552 -> 0.0306` | `-31.04%` | `-29.07%` | `100.0000%` (`gt=0, max=0.00098, nans=0`) |
| `RD_cls` (`K=24`) | `1440p` | `f32` | `0.0637 -> 0.0472` | `-26.34%` | `-25.66%` | `100.0000%` (`gt=0, max=0.00000, nans=0`) |
| `RD_cls` (`K=24`) | `1080p` | `f32` | `0.0403 -> 0.0310` | `-20.29%` | `-21.96%` | `100.0000%` (`gt=0, max=0.00000, nans=0`) |
| `SS_opn` (`n=64, lit=16.85%`, `K=16`) | `1440p` | `f16` | `0.0827 -> 0.0607` | `-23.22%` | `-21.03%` | `100.0000%` (`gt=0, max=0.00082, nans=0`) |
| `SS_opn` (`n=64, lit=16.84%`, `K=16`) | `1080p` | `f16` | `0.0485 -> 0.0364` | `-24.02%` | `-22.72%` | `100.0000%` (`gt=0, max=0.00095, nans=0`) |
| `SS_occ` (`n=64, lit=45.37%`, `K=16`) | `1440p` | `f16` | `0.1047 -> 0.0740` | `-19.56%` | `-19.96%` | `100.0000%` (`gt=0, max=0.00082, nans=0`) |
| `SS_occ` (`n=64, lit=45.37%`, `K=16`) | `1080p` | `f16` | `0.0780 -> 0.0401` | `-37.35%` | `-29.38%` | `100.0000%` (`gt=0, max=0.00095, nans=0`) |
| `SS_t3500` (`n=64, lit=16.91%`, `K=16`) | `1440p` | `f16` | `0.0512 -> 0.0401` | `-21.05%` | `-21.72%` | `100.0000%` (`gt=0, max=0.00073, nans=0`) |
| `SS_t3500` (`n=64, lit=16.90%`, `K=16`) | `1080p` | `f16` | `0.0525 -> 0.0366` | `-25.00%` | `-24.11%` | `100.0000%` (`gt=0, max=0.00067, nans=0`) |
| `SS_opn` (`K=16`) | `1440p` | `f32` | `0.0787 -> 0.0783` | `-1.06%` | `-3.74%` | `100.0000%` (`gt=0, max=0.00012, nans=0`) |
| `SS_opn` (`K=16`) | `1080p` | `f32` | `0.0755 -> 0.0745` | `-1.37%` | `-6.36%` | `100.0000%` (`gt=0, max=0.00006, nans=0`) |

## Verification

- `biome check`: `Checked 16 files in 32ms. No fixes applied.` (`biome check` across all 4 pass folders).
- `@arcward/render` `tsc --noEmit`: `0` errors.
- `@arcward/render` `vitest --project node`: `4/4` files (`22/22` tests) PASS (`sea-smoke 0.0151 ms`, `thermal-eagles 0.0247 ms`, `river-dragonflies 0.0431 ms`, `ocean-albatross 0.0316 ms`).
- Apple Metal 3 `chromium-isolated --no-file-parallelism` (`thermal-eagles`, `ocean-albatross`, `river-dragonflies`, `sea-smoke`, `wgsl-compile`): `5/5` files (`12/12` tests) PASS in `2.42s` (`f16=true, sw=false`: `river-dragonflies p50=0.1038 ms`, `ocean-albatross p50=0.1040 ms`, `thermal-eagles p50=0.0890 ms`, `sea-smoke p50=0.1974 ms`).
- `@arcward/web run build`: PASS (`1,879 modules transformed`, `✓ built in 1.87s`).
- `node tools/check/src/cli.ts`: `0` errors across all 10 changed files (`origin/main` `7e30ef12` itself had `18` unrelated pre-existing failures outside `@arcward/render` / in `upper-sprites/pass.ts`).
- `#8544` IP scan across all changed files + log: `0` hits.

# 2026-12-08: light-artificial wiring & real GPU check (Antigravity, Gemini 4 Neon High)

Task: `light-artificial` (#35, `docs/tasks/light-artificial.md`).
Branch: `antigravity/light-artificial-2` (PR 2 of 2, `Closes #35`, widening `owns` per `[claude planning]` approval on `#114` at 2026-12-08 05:28 UTC; merge left to `[claude planning]`).

## What was wired

- **`docs/tasks/light-artificial.md`**: Widened `owns` per `#114` approval to include the wiring targets in `packages/light/` and `packages/render/src/sky/` + `packages/render/workbench/sky.html`.
- **`packages/light/src/light.ts`, `index.ts`, `light.test.ts`**:
  - Dispatched `dayLengthS`, `dayFractionAt`, `timeForDayFraction`, `duskDurationS`, `lightAtInto`, and `lightUniforms` for `kind: 'artificial'` directly to `./artificial/index.ts`.
  - Exported the artificial-light helpers from `@arcward/light`.
  - Replaced the placeholder constant-fallback test in `light.test.ts` with live `axis-line` & `track-sun` dispatch assertions and added damaged `axis-line` / `track-sun` cases to the 1,000-point CPU vs WGSL mirror test.
- **`packages/light/src/shader/light-wgsl.ts` & `light-mirror.ts`**:
  - Embedded `artificialLightWgsl` into `lightWgsl` and added Apple Metal 3 safe 4-row `lightSampleAtVec4x4(l0, l1, l2, l3, sNorm, uNorm)` delegating Scheme C (`kind >= 1.5`) to `artificialLightSampleAtVec4`.
  - Kept the 3-row `lightSampleAtVec4(l0, l1, l2, sNorm, uNorm)` overload backwards-compatible for concurrent passes (`render-atmosphere`), and updated `lightSampleAt` to delegate to `lightSampleAtVec4x4`.
  - Delegated `sampleLightMirror` Scheme C to `sampleArtificialLightMirror`.
- **`packages/light/workbench/{index.html,main.ts}`**:
  - Added `artificial (ring seed)`, `artificial: axis-line`, and `artificial: track-sun` scheme options plus a `0–100%` artificial condition slider and live dead/brownout segment counts (`CPU vs WGSL mirror max |sunVisible diff| = 5.86e-6` on damaged `track-sun`).
- **`packages/render/src/sky/{pass.ts,sky.wgsl,presets.ts,workbench.ts}`, `packages/render/workbench/sky.html`, `packages/render/src/sky/artificial/artificial.wgsl.ts`**:
  - Included `SKY_ARTIFICIAL_WGSL` in `SKY_SHADER_WGSL`, passed `light3` via `lightSampleAtVec4x4` for local camera / rim wall / arch lighting, and replaced the Scheme C placeholder branch in `sky.wgsl` with `evalArtificialSource`.
  - Added smooth outward-facing Lambert limb fade (`limbFade = smoothstep(0.0, 0.22, sd / qSpine)`) to the `axis-line` luminous spine so it curves cleanly into the horizon without a sharp tangent tip or horizontal Mach band.
  - Added `Axis line` / `Track sun` toggle buttons, `Repair condition` slider (`0–100%`), `?art=` / `?cond=` URL parameters, and `__wb.setScene({ artificialKind, condition })` support in the sky workbench, plus noon-aligned `timeSForFraction` for `artificial`.
- **`tools/bench/gpu-checks/light-artificial.ts`**:
  - Framed `axis-line` (`copper-arch`) and `track-sun` (`amber-hollow`) camera pitches so both sources sit cleanly inside the `1920×1080` viewport at day, dusk, and night on `small` and `tuned` presets.

## Verification

- `pnpm test light`: 3/3 files, 25/25 tests passed (`artificialLightInto + artificialPackUniforms`: `0.908 µs/call`, `lightAtInto + lightUniforms`: `0.510 µs/call`).
- `pnpm --filter @arcward/render exec vitest run src/sky/`: 5/5 files, 23/23 tests passed (real Chromium WebGPU `SkyPass` + `SKY_ARTIFICIAL_WGSL`, `0.00%` golden diff on `great-night` and `tuned-night`, `0.014 ms` sky CPU encode).
- Interactive sky & light workbenches verified on Apple Metal 3 Chromium (`0` console/page errors; inspected `axis-line` pristine + damaged `35%`, `track-sun` day/dusk/night with dark shrouded midnight orb, and light workbench strip chart).
- Typecheck (`@arcward/light`, `@arcward/render`, `@arcward/tool-bench`), Biome check, and `node tools/check/src/cli.ts`: 0 errors, 0 warnings.
- Real Apple Metal 3 GPU check (`pnpm bench --gpu-check light-artificial`, re-run after PR #248 fixed `#209` `GpuTimer` and committed in `docs/log/gpu/2026-12-08-light-artificial.md` + 12 full-resolution `1920×1080` PNGs):
  - Adapter: `apple · metal-3` (`timestamps: true`), Chrome `159.0.8154.6`, `darwin-arm64`.
  - Scene `light-artificial-sky-pan` (`high`, 8 s, `1920×1080`): `render.frame` `n = 1197`, p50 `0.06 ms` / p95 `0.37 ms` / p99 `0.45 ms`; `sim.tick` p50 `0.05 ms` / p95 `0.28 ms`; **`gpu.sky` p50 `2.16 ms` / p95 `2.37 ms`** (`n = 299`) alongside **`gpu.tonemap` p50 `2.27 ms` / p95 `2.38 ms`**. Note: `gpu.sky` is faster than the 1-texture `tonemap` blit and within `+0.15 ms` of baseline `render-sky` (`2.011 ms` / `2.050 ms` in `#248`), reflecting Apple Silicon low-load GPU P-state clocks at ~150 fps; `needs-gpu-check` label is kept on PR #239 since the raw P-state reading (`2.16 ms`) reports `OVER` the `1.5 ms` budget.
  - Visually inspected `small` and `tuned` full-resolution captures across `axis-line` (`copper-arch`) and `track-sun` (`amber-hollow`) at day, dusk, and night: bright noon spine/orb + engineered guideway rail, dusk dimming + dead-rail gaps, and dark starry midnight with zero spurious glare.

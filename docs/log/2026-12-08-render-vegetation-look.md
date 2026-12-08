# 2026-12-08 — render-vegetation-look (#162)

Tool/model: Antigravity (`gemini-pro-next` / `auto`)
Issue: `#162` (`render-vegetation-look`, M1.5 Wave 7)
PR: draft `#392` (`antigravity/render-vegetation-look-162`, branched from `origin/main` `6b6a400` directly against `@arcward/core`, zero local mirrors; held as **draft** until `#152`, `#154`, and `#156` land on `main` and `#84`/`#85` enable integrated scene wiring & GPU budget verification).

## Contract alignment with `#152` (`render-hifi-integration`)

Confirmed verbatim against `@render-post`'s neutral stubs in draft PR `#368` (swarm board `#588`, `#601`, `#615`) so replacing the stub files touches zero plant-pass interfaces:

- `packages/render/src/vegetation-look/wind.wgsl` + `wind.ts`:
  - `windOffset(worldPos: vec3<f32>, stiffness: f32, phase: f32, wind: vec4<f32>) -> vec3<f32>` (`stiffness = 1.0` rigidly pinned root returning `vec3(0.0)`, `stiffness = 0.0` full wind flex; zero bindings, driven exclusively by `frame.wind`).
  - Additive shared helpers: `windAt(worldSU, wind) -> vec3<f32>` (`velS, velU, gust01`), `windTreeDisplacement(...)` (trunk bend + per-channel independently `TAU`-wrapped leaf flutter), and `windBladeDisplacement(...)` (quadratic blade flex in phase with canopy gusts + non-positive vertical foreshortening with `r2 <= 0.0` guard against `-0.0`).
  - Exact `WIND_PERIOD_M = 1024.0 m` periodic `C²` quintic gust octaves (64 m macro fronts + 32 m rolling streaks + cross sway) and spatially uniform base frequency terms so phase gradients stay bounded at multi-hour `windTime`. Paired with float64 `wrapWindOriginSU(originS, originU, out)` in `wind.ts` to keep wind phase continuous across `1,000 m` floating-origin rebases on great rings (`9.6e11 m` verified in unit tests).
- `packages/render/src/vegetation-look/foliage.wgsl` + `foliage.ts`:
  - `shadeFoliage(baseLit, albedo, normal, viewDir, sunDir, sunColor, thickness, shadow) -> vec3<f32>` adds soft forward-wrap lift around the Lambertian terminator, Barré-Brisebois normal-distorted backlit subsurface scattering (`H_back = normalize(L + N * 0.35)`) with hue-preserving Beer-Lambert transmission tinting (so both warm crimson/emerald and alien turquoise/violet palettes stay luminous), broad reverse wrap, and subtle grazing cuticle sheen (`h16` Blinn-Phong + Schlick-like cubic Fresnel) on top of `baseLit`. Returns `max(baseLit, 0)` unchanged when `thickness >= 1.0` or `shadow <= 0.0`, and never rescales the caller's ambient/AO term.
  - Additive shared helpers: `foliageClumpDetail(...)` (two-scale periodic 3D leaf-clump albedo, normal perturbation, and crevice/rim thickness variation faded smoothly over `45..220 m` macro / `14..75 m` micro with zero screen derivatives) and `farForestTerrainColor(...)` (blends distant terrain albedo across `[impostorFadeStartM, impostorFadeEndM]` = `1,800..3,000 m` toward chroma-calmed, cavity-darkened canopy colour with grazing-angle silhouette fill).
- `packages/render/src/vegetation-look/index.ts`: internal barrel export (leaves `packages/render/src/index.ts` untouched per `owns`).
- `packages/render/src/vegetation-look/preview-shader.ts` & `tools/bench/gpu-checks/render-vegetation-look.ts`:
  - Standalone `ref-into-the-star` backlit grove + foreground wind-rippled ground proxy + distant forested ridge (`1,800..3,000 m`) full-screen preview shader and headless-by-default Chromium WebGPU capture script (`1280×720`, 7 PNGs + `report.json`).

## Issues found & fixed during implementation

1. **Signed `-0.0` in still-air `windBladeDisplacement`:** guarded `r2 === 0` (`wind.ts`) / `r2 <= 0.0` (`wind.wgsl`) to return strict `(0, 0, 0)`.
2. **Layer import check on inline HTML template in `tools/bench/gpu-checks/render-vegetation-look.ts`:** re-exported `FRAME_UNIFORMS_BYTES` and `writeFrameUniforms` from `packages/render/src/vegetation-look/preview-shader.ts` so `tools/bench` has no direct `@arcward/core` specifier.
3. **WGSL compilation fixes caught on first CI / Chromium compile (`e561ca6`):** removed `_` digit separators from WGSL `u32` hex literals in `wind.wgsl` and `foliage.wgsl`, and added explicit parentheses when mixing `*` and `^` in `windHash2` and `foliageHash3`.
4. **Spurious `/favicon.ico` 404 console error in `render-vegetation-look.ts`:** added `<link rel="icon" href="data:,">` and captured `canvas.toDataURL('image/png')` synchronously after `device.queue.submit(...)` before yielding to `onSubmittedWorkDone()`.

## Verification

### CPU / Node checks
- `pnpm exec biome check packages/render/src/vegetation-look/ tools/bench/gpu-checks/render-vegetation-look.ts` — PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/render typecheck` — PASS.
- `pnpm --filter @arcward/tool-bench typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run src/vegetation-look/vegetation-look.test.ts` — PASS (`11/11` tests).
- `pnpm --filter @arcward/tool-bench test` — PASS (`6/6` files, `24/24` tests, `7.12 s`).

### Standalone real-GPU check (Apple Metal 3, silent headless Chromium)
Adapter: `apple · metal-3` (`headless: true`, `timestamps: true`).
- `pnpm --filter @arcward/render exec vitest run src/vegetation-look/vegetation-look.browser.test.ts` — PASS (`2/2` tests, `422 ms`, `0` console/WebGPU validation errors):
  - `compiles WGSL includes and matches TypeScript reference mirrors on GPU`: verified 0 compile errors and numerical parity across all 7 WGSL helpers (`windAt`, `windOffset`, `windTreeDisplacement`, `windBladeDisplacement`, `foliageClumpDetail`, `shadeFoliage`, `farForestTerrainColor`) over 4 test rows (backlit crimson breeze, still air + pinned root + opaque bark + far ridge, shadowed alien turquoise + mid far-forest transition, front-lit alien violet near clump detail fade boundary).
  - `renders visibly backlit canopies and coherent wind shift in the standalone into-the-star preview`: passed backlit canopy luma `> 1.1× opaque`, breeze frame diff `> 0.002`, and still-air `maxDiff === 0`.
- `node tools/bench/gpu-checks/render-vegetation-look.ts --headless` — exit `0`, `errors: []`, artifacts saved under `docs/log/gpu/2026-12-08-render-vegetation-look/`:
  - Standalone full-screen preview shader (`1280×720`, `samples: 40`): `p50 = 0.852 ms`, `p95 = 1.985 ms`. *(Diagnostic timing of the synthetic full-screen preview shader only — **not** the integrated `trees` + `groundcover` pass budget.)*
  - Visual inspection of all 7 committed PNGs:
    - `ref-into-the-star-backlit.png`, `ref-into-the-star-opaque.png`, `ref-into-the-star-split.png`: clear split between flat dark mahogany opaque baseline (`thickness = 1.0`, left) and luminous backlit ruby/amber/gold crowns (`shadeFoliage` + `foliageClumpDetail`, right) with darker dense inner clump pockets, brighter thin rims, opaque dark trunks, grounded canopy shadow on the meadow, and smooth distant ridge haze across `1,800..3,000 m`.
    - `ref-into-the-star-alien.png`: vivid emerald backlit rim visible on the back-right crown; preview-camera limitation noted honestly — the back-left turquoise crown is largely occluded behind the left foreground crimson canopy from this viewpoint (turquoise and violet transmission brightness and parity are verified numerically in unit + compute parity tests).
    - `wind-t0.png`, `wind-t1.png`, `wind-t2.png` (`wind = [8.5, 2.8, 0.95, t]` at `t = 0.0 / 1.2 / 2.4 s`): coherent canopy crown sway and internal clump shift across frames (with the background crown emerging past the left foreground edge by `t = 2.4 s`) while trunk bases stay planted.
    - Preview shader uses ellipsoidal analytic crowns and a regular striped synthetic grass-ripple ground proxy rather than branched `#85` trees or `#84` groundcover blades.

## Still waiting on (`needs-gpu-check`)
- Merging dependencies `#152` (`render-hifi-integration`), `#154` (`render-atmosphere-hifi`), and `#156` (`render-shadows`) — plus `#84` (`render-ground-cover`) and `#85` (`render-trees`) — to `main`, wiring the integrated calls where needed, and running the real integrated `ref-into-the-star` capture and GPU pass budget check (`laptop 1.3 ms`, `hero 2.2 ms`).

# 2026-12-08 — render-vegetation-look (#162)

Tool/model: Antigravity (`gemini-pro-next` / `auto`)
Issue: `#162` (`render-vegetation-look`, M1.5 Wave 7)
Branch: `antigravity/render-vegetation-look-162` (branched from `origin/main` `6b6a400` with `#151 contract-render-hifi` live; held as **draft** until `#152`, `#154`, `#156`, `#84`, and `#85` land and `main-red` `#387` clears).

## Contract alignment with `#152` (`render-hifi-integration`)

Matches `@render-post`'s neutral stub signatures (`#588`) verbatim so replacing the stub bodies touches zero plant-pass files:

- `packages/render/src/vegetation-look/wind.wgsl`:
  - `windOffset(worldPos: vec3<f32>, stiffness: f32, phase: f32, wind: vec4<f32>) -> vec3<f32>` (`stiffness = 1.0` rigidly pinned root returning `vec3(0.0)`, `stiffness = 0.0` full wind flex; zero bindings, driven by `frame.wind`).
  - Additive shared helpers: `windAt(worldSU, wind) -> vec3<f32>` (`velS, velU, gust01`), `windTreeDisplacement(...)` (trunk bend + per-channel independently wrapped leaf flutter), and `windBladeDisplacement(...)` (quadratic blade flex in phase with canopy gusts + non-positive vertical foreshortening).
  - Exact `WIND_PERIOD_M = 1024.0 m` periodic `C²` quintic gust octaves (64 m macro fronts + 32 m rolling streaks + cross sway) and spatially uniform base frequency terms so phase gradients stay bounded at large `windTime`. Paired with float64 `wrapWindOriginSU(originS, originU, out)` in `wind.ts` to keep wind phase continuous across `1,000 m` floating-origin rebases on great rings.
- `packages/render/src/vegetation-look/foliage.wgsl`:
  - `shadeFoliage(baseLit, albedo, normal, viewDir, sunDir, sunColor, thickness, shadow) -> vec3<f32>` adds soft forward-wrap lift around the Lambertian terminator, normal-distorted backlit subsurface scattering (`H_back = normalize(L + N * 0.35)`) with hue-preserving Beer-Lambert transmission tinting (so both warm crimson/emerald and alien turquoise/violet palettes stay luminous), broad reverse wrap, and subtle grazing cuticle sheen on top of `baseLit`. Returns `max(baseLit, 0)` unchanged when `thickness >= 1.0` or `shadow <= 0.0`, and never rescales caller's ambient/AO term.
  - Additive shared helpers: `foliageClumpDetail(...)` (2-scale periodic 3D leaf-clump albedo, normal perturbation, and crevice/rim thickness variation faded smoothly over `45..220 m` with zero screen derivatives) and `farForestTerrainColor(...)` (blends distant terrain albedo past `impostorFadeStartM..impostorFadeEndM` toward chroma-calmed, cavity-darkened canopy colour with grazing-angle silhouette fill).
- `packages/render/src/vegetation-look/preview-shader.ts` & `tools/bench/gpu-checks/render-vegetation-look.ts`:
  - Standalone `ref-into-the-star` backlit grove + foreground wind-rippled meadow + distant forested ridge (`1,800..3,000 m`) preview shader and headless-by-default GPU check script (`1280×720`, capturing backlit, opaque baseline, split comparison, mixed alien palette, and `t = 0.0 / 1.2 / 2.4 s` wind frames).

## Verification & open follow-ups

- Pending initial CPU checks, standalone WebGPU browser test (`vegetation-look.browser.test.ts`), and headless Metal 3 GPU check capture (queued cleanly after active Mac GPU locks).
- Not yet verified in integrated frame: full `trees` + `groundcover` GPU line (`laptop 1.3 ms`, `hero 2.2 ms`) and integrated `ref-into-the-star` capture await `#152`, `#154`, `#156`, `#84`, and `#85` landing on `main`.

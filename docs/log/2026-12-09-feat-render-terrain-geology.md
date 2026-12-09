# 2026-12-09 — Geological Cliff-Strata, Fracture Crevices, Talus/Scree Transition & Alpine Snow-Sastrugi Detail

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-terrain-geology`
- **Scope (4 files strictly inside `packages/render/src/terrain/**` + log; zero `packages/core`, `horizon-skirt/`, `water/`, `trees/`, `groundcover/`, or `pnpm-lock.yaml` edits; zero extra render passes, textures, or uniform bytes):**
  - `packages/render/src/terrain/terrain-material.wgsl`:
    1. `applyCliffGeology(...)` — strictly gated to steep exposed rock/cliff slopes (`slope > 0.42`, smooth onset `0.42..0.62`, fading cleanly `1.4..4.8 km`, zero cost on flat meadows/beaches/water). Combines gently 4096 m-periodic warped horizontal sedimentary bedding strata (mineral ochre/slate tonal banding + vertical ledge normal bevel) with sharp vertical fracture crevices via algebraic ridged noise (`zero pow()`).
    2. `applyTalusScreeTransition(...)` — strictly gated to foothill transition band (`slope ∈ [0.30, 0.50]`, fading `320..1200 m`). Blends 2 m cobble & 8 m scree-apron mottling, roughness lift (`0.88`), and cobble-tilt normal relief toward the province's rock/slope tint so cliffs transition organically into grass/soil foothills.
    3. `applyAlpineSnowSastrugi(...)` — strictly gated to `snowMask > 0.005` (`d < 5.5 km`). Uses exact `4096 m`-periodic 4:1 anisotropic 45° wind-aligned lattice noise (`128` & `512` cycles per `4096 m`, zero rebase seam) to sculpt wind-carved snow sastrugi normals, subtle crust-vs-powder roughness variation, and cool glacial sky-blue tinting in leeward snow hollows.
  - `packages/render/src/terrain/pass.ts` — wires identical `applyTalusScreeTransition`, `applyCliffGeology`, and `applyAlpineSnowSastrugi` calls into `evaluateTerrainSurfaceFar` so near (`<= 530 m`) and far (`> 530 m`) terrain tiles transition seamlessly with zero boundary pop.
  - `packages/render/src/terrain/pass-lifecycle.test.ts` & `packages/render/src/terrain/surfaces-wiring.browser.test.ts` — pins WGSL composition, M1 `fsM1` invariance, and real Apple Metal 3 WebGPU cliff-strata contrast, alpine snow-sastrugi relief + cool glacial blue, and zero GPU validation errors.

## Verification

- `pnpm exec biome check packages/render/src/terrain/`: PASS (`0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors).
- `node tools/check/src/cli.ts`: PASS (all `14` repo checks including `wgsl`, `exports`, `content-manifest`).
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/`: **13/13 files, 93/93 tests PASS** (`1.42 s`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/surfaces-wiring.browser.test.ts src/terrain/ocean-seam.browser.test.ts src/terrain/pass.browser.test.ts src/terrain/water-glint.browser.test.ts src/terrain/queue.browser.test.ts`: **5/5 files, 28/28 tests PASS** (`8.30 s` on real Apple Metal 3 WebGPU; `terrain golden: 0 of 9216 pixels differ`, `great-ring seam vs far: 2 of 9216 pixels differ`, steep cliff strata/crevices contrast & alpine snow sastrugi relief + cool glacial blue verified with `0` GPU validation errors).

# 2026-12-08 — render-water (`#323`)

- **Agent:** `[antigravity gemini-pro-next]`
- **Branch:** `antigravity/render-water-323` (off verified-green `513120f`, which includes `contract-render-hifi`, `contract-water`, `content-water-looks`, `worldgen-water-network`, and `worldgen-water-carve`)
- **Spec:** `docs/tasks/render-water.md`
- **Design:** `docs/design/35-water.md`, `docs/design/34-rendering-pipeline.md`, `docs/design/33-visual-target.md`
- **Status:** In progress — draft PR opened to lock `#323`. Stays draft until `#152` (`render-hifi-integration`, PR `#368`) and `#160` (`render-reflections`, PR `#362`) land on `main`.

## Plan

1. Inspect `@arcward/core`'s water contract (`waterSurface`, `waterFlow`, `waterKind`, `WaterKind`, `TileData`), `@arcward/content`'s water looks (`WaterLook`), and `tools/bench/scenes/` conventions.
2. Build pure TypeScript mirrors & unit tests (`packages/render/src/water/math.ts` + `math.test.ts`):
   - Two-phase flow-mapped UV advection & triangular phase-blend weights (continuous, unit-sum, zero pop across integer phase wrap);
   - Beer–Lambert depth-based absorption curve driven directly by `WaterLook` clarity/colour;
   - Multi-octave Gerstner wave height + normal evaluator scaled by `look.waveScale` (`laptop`: 2 waves, `hero`: 5 waves);
   - Foam mask combining shore depth fade, flow speed, and steep bed/surface drop;
   - Coarse non-overflowing `waterSurface` depth encoding (`#349`: log-encoded view depth so float16 never overflows at ring scale, octahedral local normal, packed water kind/flags where `0` = no water).
3. Build tile water upload/cache helper (`packages/render/src/water/tiles.ts`) reusing `buildTerrainGridMesh(TILE_QUADS)` for wet tiles only (`waterKind` contains any non-dry sample; zero GPU draw submitted for dry tiles).
4. Build WGSL shaders (`packages/render/src/water/water.wgsl` + temporary local `reflection-at.wgsl` shim deleted once `#152`/`#160` merge) supporting:
   - `prepassKind = 'waterSurface'` depth-tested read-only (`'greater'`, `depthWriteEnabled: false`) writing `waterSurface` (`rgba16float`);
   - `WaterPass` (`order = PASS_ORDER.water = 280`, `flag = 'render-water'`):
     - `hero` tier: two-phase flow-mapped procedural normals, 5 Gerstner waves scaled by `waveScale`, refraction of `ctx.targets.views.sceneCopy` with depth-based Beer–Lambert absorption, edge/speed/drop foam, `reflectionAt(uv, reflectDir, roughness)` (SSR + sky-and-arch probe), Schlick Fresnel + star specular glint, `WaterLook` emissive term for glowing looks, smooth far-distance fade into the terrain water material;
     - `laptop` tier: single-phase flow, 2 Gerstner waves, tinted depth fade (no `sceneCopy` refraction tap), probe reflection, foam, Fresnel glint, emissive glow;
     - Fullscreen underwater tint & exponential depth fog when camera lies below the local water surface.
5. Add workbench (`packages/render/workbench/water.html` + `packages/render/src/water/workbench.ts`) showing synthetic carved river bend, mirrored lake reflecting a sky arch, open stormy sea, and a glowing water preset, plus look/tier/wind/underwater toggles.
6. Add WebGPU browser test (`packages/render/src/water/pass.browser.test.ts`), benchmark scenes (`tools/bench/scenes/river-noon.ts`, `tools/bench/scenes/stormy-sea.ts`), and headless-by-default Metal 3 GPU check (`tools/bench/gpu-checks/render-water.ts`).

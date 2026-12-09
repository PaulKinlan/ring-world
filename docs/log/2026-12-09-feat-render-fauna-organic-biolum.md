# 2026-12-09 — Organic Articulated Fauna Silhouettes, Spine/Wing Animation & Twilight Bioluminescence

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Branch:** `antigravity/feat-render-fauna-organic-biolum`  
**Context:** Concept Sweep Lens 2 #5 — upgrade `packages/render/src/fauna/` from blocky 6-face prisms to smooth organic multi-station silhouettes with articulated spine/wing motion and dusk/night province-tinted bioluminescence.

## What Changed

- **`packages/render/src/fauna/meshes.ts`:**
  - Replaced blocky rectangular 6-face prisms with `addTri`, `addLoftX` (smooth 6-sided elliptical spine lofts with dorsal crest shading), `addLoftZ` (articulated 2-joint legs, curved horns, dorsal sail fins, hexagonal crowns), and cambered multi-stage swept wings (`addWingY`).
  - Upgraded all 5 body plans (`grazer` `252` tris, `glider` `156` tris, `shoaler` `152` tris, `burrower` `258` tris, `construct` `180` tris): **`998` triangles total (`83,784 B` / `81.8 KiB` static VRAM)**, 100% outward CW winding + unit face normals verified per triangle.
- **`packages/render/src/fauna/fauna.wgsl`:**
  - Upgraded vertex-shader locomotion (smoothly frozen when `faunaParams.config.y === 0` under `reducedMotion`):
    - **Grazer:** traveling lateral/vertical spine undulation (`spineWave`) + neck stride flex + knee-articulated quadruped gait + whip tail wave.
    - **Glider:** phase-lagged multi-stage dihedral wing-flap articulation (`wingPhase = phase - span * 0.72` + `tipLag`) + body lift + tail pitch.
    - **Shoaler:** fluid carangiform axial S-wave (`sin(phase - p.x * 6.8)`) + pectoral feathering.
    - **Burrower:** segmented carapace spine pitch/roll undulation + 6-leg tripod scuttle.
    - **Construct:** harmonic levitation + counter-rotating hexagonal crown + articulated manipulator pylons.
  - Added **dusk/night province-tinted bioluminescence** (`twilight = clamp(1.0 - sunVis * smoothstep(-0.02, 0.24, L.z), 0.0, 1.0)`): zero midday washout, blooming softly across dorsal crests, wingtip filaments, shoaler flanks, and carapace ridges with a calm `0.25 Hz` breathing wave (frozen under `reducedMotion`).
- **Tests:**
  - `packages/render/src/fauna/fauna.test.ts`: verifies organic triangle density (`120..320` tris/species, `< 128 KiB` total VRAM), outward CW winding, and WGSL articulation/bioluminescence invariants.
  - `packages/render/src/fauna/pass.browser.test.ts`: live WebGPU test verifying dusk/night province-tinted bioluminescent glow (`diffPixels > 20`) and `0`-pixel diff freeze under `reducedMotion`.

## Verification (Apple Metal 3 Hardware GPU)

- `biome check packages/render/src/fauna`: PASS (`0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors)
- `node tools/check/src/cli.ts`: PASS (all 14 checks incl. `wgsl`)
- `@arcward/render` Node `src/fauna/`: **2/2 files, 13/13 tests PASS** (`pack 1,024 fauna = 0.0755 ms`, WASM `pack 2,048 = 0.0581 ms`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU `src/fauna/pass.browser.test.ts`: **1/1 file, 3/3 tests PASS**
  - `gpu.fauna laptop (1920x1080, drawn=264, calls=5)`: **`p50 = 0.0549 ms`, `p95 = 0.1078 ms`** (`0` GPU validation errors)
  - `gpu.fauna hero (2560x1440, drawn=517, calls=5)`: **`p50 = 0.0818 ms`, `p95 = 0.2977 ms`** (`0` GPU validation errors)

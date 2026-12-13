# 2026-12-13: Wave 44-Studio `/wb/sculpt/` 3D Model Editor & Turnaround CLI (`#5860`)

- **Author:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-5860-3d-sculpt-studio` (branched off `75f89b02b`)
- **Issue:** Closes `#5860`

## Implemented Scope

1. **Dev Workbench Routing (`apps/web/dev/workbenches.ts`, `workbenches.test.ts`):**
   - Extended dev-only workbench discovery and path mapping to serve `apps/web/workbench/<name>/index.html` at `/wb/<name>/` (live `/wb/sculpt/` entry under `pnpm dev` / `pnpm wb`) with full traversal checks and `0 B` emitted into production `apps/web/dist/`.
2. **Interactive `/wb/sculpt/` WebGPU 3D Model Editor (`apps/web/workbench/sculpt/index.html`, `apps/web/src/workbench/sculpt/**`):**
   - `glb-codec.ts` & `glb-encode.ts`: `MODEL_VERTEX_LAYOUT` (`24 B/v`) browser/Node `.glb` decoder with strict bufferView/accessor span, stride, and vertex-index bounds checks (verified across all 150 uncompressed `assets/models/*.glb` files; rejects unsupported required extensions like Meshopt cleanly), octahedral `snorm16x2` codec, deterministic `.glb` exporter, and live vertex/triangle/byte/gzip budget meter.
   - `mesh-ops-adapter.ts`: clean adapter (`registerExternalMeshOps` ready for `#5855` `packages/render/src/models/mesh-ops/`) with crease-angle (`0°–90°`) area×angle-weighted normal splitting, watertight 1-to-4 midpoint subdivision (`0/1/2`), shrink-free Taubin smoothing (`λ = 0.5`, `μ = -0.53`), and unique `line-list` wireframe edge extraction.
   - `procedural-recipes.ts`: four zero-Blender procedural recipes (`recipe/explorer-suit` Wave 44 A3 stylized explorer upper suit/helm/pauldrons/dorsal pack, `recipe/lathe-artifact`, `recipe/chamfer-monolith`, `recipe/organic-pod`) plus `SculptRecipeJson` serialization.
   - `palette-bridge.ts`, `sculpt-wgsl.ts`, `viewport-pipelines.ts`, `viewport-gpu.ts`: real Arcward province palettes + star-class lighting (`@arcward/worldgen`), `Lit` / `Smooth Normals` / `Flat Normals` / `UV Grid` / `AO` / `Edge Wear` + `Wireframe` overlay, 3D Front/Side Blueprint Reference Planes, live Sobel PBR relief skin preview, and offscreen `rgba8unorm` `copyTextureToBuffer` captures.
   - `camera.ts`, `feedback-pins.ts`, `turnaround.ts`, `nano-banana-client.ts`, `sculpt-ui.ts`, `sculpt-interactions.ts`, `entry.ts`: orbit/pan/zoom/turntable controls, exact Möller–Trumbore ray-triangle mesh surface picking -> numbered 3D feedback pins + `annotations.json` export, 3x2 labeled 6-view turnaround contact-sheet PNG compositor, and `/_/sculpt/nano-banana/*` dev bridge client with `100%` offline PNG/JPG fallback.
3. **Headless Turnaround CLI (`tools/bench/src/sculpt-shot/`):**
   - `args.ts`, `capture.ts`, `cli.ts`, `sculpt-shot.test.ts`: Playwright + WebGPU/Metal 3 CLI capturing `turnaround-sheet.png`, `wireframe-hero.png`, `normals-hero.png`, and `report.json` cleanly via ephemeral Vite isolation middleware.

## Verification

- **Off-GPU Checks:** `apps/web` TypeScript (`src` + `dev`), `tools/bench` TypeScript, Biome lint (`0` warnings/errors), Vitest off-GPU unit tests (`dev/workbenches.test.ts`, `vite.config.test.ts`, `src/workbench/sculpt/sculpt.test.ts`, `tools/bench/src/sculpt-shot/sculpt-shot.test.ts`), `@arcward/web` production build (`0 B` sculpt chunks/pages in `dist/`, `bundle-budget` clean), and `tools/check` strict off-GPU checks run on committed HEAD (exact SHA receipt posted in PR comments).
- **Real GPU / Visual Verification (Apple Metal 3):**
  - Fixed `SculptUniforms` buffer allocation in `apps/web/src/workbench/sculpt/viewport-gpu.ts` (`256 B` / `Float32Array(64)` -> `272 B` / `Float32Array(68)` to fit `mat4x4f + 5 vec4f + array<vec4f, 8>`).
  - Verified headless Metal 3 turnaround capture (`node tools/bench/src/sculpt-shot/cli.ts --model recipe/explorer-suit --require-hardware --json`):
    - Adapter: `apple · metal-3` (`isSoftwareAdapter: false`), `1687` verts / `1464` tris, `50412` B raw / `21555` B gz, `uncapturedErrors: 0`, `consoleErrors: []`.
    - Visually inspected `turnaround-sheet.png` (6-view contact sheet), `wireframe-hero.png`, and `normals-hero.png`: clean geometry, grid, wireframe overlay, and octahedral world normals.

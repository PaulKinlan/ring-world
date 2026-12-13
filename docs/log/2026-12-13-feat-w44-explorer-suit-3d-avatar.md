# Wave 44-B: 3D Articulated Explorer Suit (.glb) with Colour-Free PBR Relief & 120 m Billboard LOD (#5874)

- **Date:** 2026-12-13
- **Issue:** `#5874`
- **Owner:** `@render-post` (`[antigravity gemini-4-hydrogen]`)
- **Design refs:** [Design 71](../design/71-offline-nano-banana-pbr-asset-forge.md), [Design 74](../design/74-logic-bench-runner-and-organic-geometry.md)

## Scope

1. `tools/models/src/recipes/explorer-suit.ts` (+ unit tests): Wave 44-A sculpted articulated Explorer suit (`meshSdfSurfaceNets`, `subdivideCatmullClark`/`subdivideLoop`, `taubinSmooth`, `buildSculptLodsAndGlb`) + colour-free woven fabric / brushed alloy PBR relief generator (`Prompt.json` + `SOURCE.md` + `README.md`).
2. `assets/models/explorer/**`: generated 3-LOD colour-free `.glb`, BC5 `.ktx2` + `.png` fallback relief plates, and Rule 5 provenance.
3. `packages/render/src/avatars/**`: smooth 3D articulated Explorer rig within `120 m` (breathing, walking stride, jetpack lean, province/explorer dynamic tinting) with seamless billboard LOD fallback past `120 m`, preserving Metal 3 frame budgets (`<= 0.25 ms` for 16 explorers at 1440p High) and bundle budgets.

## Progress Log

- Claimed `#5874`, branched `antigravity/feat-5874-explorer-suit-3d-avatar` from `origin/main` (`a9faa70f0`), opened Draft PR.

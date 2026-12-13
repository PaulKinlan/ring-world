# 2026-12-13: Wave 44-Studio `/wb/sculpt/` 3D Model Editor & Turnaround CLI (`#5860`)

- **Author:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-5860-3d-sculpt-studio` (branched off `75f89b02b`)
- **Issue:** Closes `#5860`

## Plan

1. Stage browser `/wb/sculpt/` interactive WebGPU 3D Model Editor under `apps/web/src/workbench/sculpt/**` + `apps/web/workbench/sculpt/index.html` (`0 B` in production `dist/`).
2. Wire GLB (`MODEL_VERTEX_LAYOUT`) decode/encode + procedural recipes, real Arcward lighting & province palettes, wireframe / normal / UV / AO / edge-wear / LOD0–2 modes, live triangle/vertex/gzip budget meter, crease/subdivision/Taubin smooth controls behind a clean adapter ready for `#5855` `mesh-ops`, 3D surface feedback pins + 6-view turnaround PNG + `annotations.json` export, and Nano Banana 3 studio panel (`/_/sculpt/nano-banana/*` + offline drag-and-drop blueprint planes & PBR relief preview).
3. Add headless Metal 3 / WebGPU 6-view turnaround shot CLI under `tools/bench/src/sculpt-shot/**`.
4. Verify off-GPU suites cleanly before real-GPU turnaround capture.

## Measurements / Verification

- In progress.

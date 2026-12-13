# 2026-12-13 — Fix #5785: Digging terrain cutout void holes & Walk under-terrain safety

- **Tool / model:** Antigravity (`dig-cutout-collision`)
- **Issue:** `#5785` (`[bug] P0 Digging breaks terrain: ground holes appear when turning around and Walk player falls underneath the terrain shell`)
- **Branch:** `antigravity/fix-digging-holes-and-fallthrough`
- **Coordination:** Disjoint from `#5781` (`apps/web/src/digging/**`, `apps/web/src/flags/digging.ts`, `packages/audio/src/**`); owns `packages/render/src/digging/**`, terrain cutout integration in `packages/render/src/terrain/**` and `packages/render/src/terrain-clipmap/**`, and carved-terrain collision / Walk under-terrain safety in `packages/sim/src/digging/**` and `packages/sim/src/player/**`.

## Investigation Findings (In Progress)

1. **Render cutout void holes (`packages/render/src/terrain/pass.ts`, `terrain.wgsl`, `digging/pass.ts`):**
   - `TerrainPass.#uploadDigCutouts` currently deduplicates cutouts purely in 2D `(s, u, spanM)` and discards `origin.h`, causing `isInDigCutout(in.digSU)` in `terrain.wgsl` (and `fsPrepass` / `fsPrepassFar` / `terrain-clipmap-fs.wgsl`) to discard terrain fragments at *all* elevations inside a `16 m × 16 m` column.
   - On sloping terrain (reproduced directly on `/r/rakar-heza?class=bishop` at both `(ts0=0, s=0, u=0)` and `(ts0=5, s=32, u=0)`), ghost-neighbour chunks and columns crossing `16 m` vertical chunk boundaries (`ch = 11 / 12` at `h = 192 m`, `ch = 14 / 15` at `h = 240 m`) produce `0`-triangle chunks or partial-footprint meshes (e.g. `Chunk 0:-2:15` covering only `u ∈ [12.98, 15.97]` while `groundH ∈ [232.34, 240.94]`), punching large sky/void holes through the terrain shell when turning around.
   - `TerrainPass` also cuts out footprints immediately when `setDigCutouts` is called, even before `DiggingPass.#drainUploads` (capped at `4` chunks/frame) has meshed/uploaded a chunk, or when `DiggingPass` drops/skips a chunk (0 triangles, capacity, or Option B window).
2. **Walk collision & under-terrain recovery (`packages/sim/src/player/**`, `packages/sim/src/digging/**`):**
   - Auditing carved-volume collision, overhang/ceiling pushdown, and missing steady-state Walk under-terrain safety invariant / recovery guard.

## Planned Fixes

- Enforce height-aware 3D cutout bounds and live `DiggingPass` resident-chunk synchronization in `TerrainPass` / `TerrainClipmap` / `DiggingPass` so `TerrainPass` never discards terrain outside covering `DiggingPass` geometry.
- Fix any `DiggingPass` `DIG_LARGE_RING` prepass/lit parity or perimeter cutout seam issues.
- Add Walk-mode carved-volume floor/solid safety invariant and under-terrain recovery guard in `packages/sim/src/player/**` + `packages/sim/src/digging/**` with deterministic regression tests.
- Add real-WebGPU browser regression tests in `packages/render/src/digging/pass.browser.test.ts`.

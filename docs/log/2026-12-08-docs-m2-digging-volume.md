# 2026-12-08 docs(tasks): add m2-digging-volume task specification

Tool: Antigravity, model `auto` (swarm worker `worldgen-terrain`).
Branch: `antigravity/docs-m2-digging-volume` (branched off green `f17123d` while `main-red`
`#491` is being fixed by `player-controller`).

## What was done

- Added `docs/tasks/m2-digging-volume.md` breaking out the foundational M2 worldgen volume
  layer from `docs/design/10-digging-and-building.md` (decision
  `2026-12-07-digging-and-building`, approved milestone entry in
  `docs/plan/2026-12-08-implementation-plan.md` section 18):
  - `16 × 16 × 16` interior chunks at `1 m` voxel spacing (`4 × 4` columns per
    `TILE_BASE_M = 64 m` tile, exact wrap modulo `ctx.tilesAround0 * 4` for great-ring
    float64 safety) with `VOLUME_PAD = 1` (`18³`) padded mesh-input blocks for downstream
    `m2-digging-mesh`.
  - Narrow-band clamped `Int8Array` signed-distance encoding (`±2 m` → `[-127, 127]`,
    `~1.57 cm` step) with sparse allocation strictly for edited chunks, lazily allocated
    material overrides (`VOLUME_MATERIAL_INHERIT = 0xff`), automatic eviction of restored
    chunks, and a versioned little-endian binary codec with `RangeError` validation.
  - Pure deterministic `foundationHeightAt`, `subsurfaceMaterialAt` (reusing existing
    `ctx.materialIds` so no contract/content blocker is introduced), and `baseDensityAt`
    clamped strictly so neither brush ops (`dig`, `fill`, `flatten`, `smooth`) nor
    unpacked buffers can breach the unbreakable ring foundation.
  - `groundWithVolume` and `raycastVolume` adapters preserving the existing `Ground` and
    `raycastGround` seams with zero-allocation fast paths on untouched terrain.
  - Tests-first plan, provisional per-operation budgets (`10×` CI ceiling per `AGENTS.md`
    rule 9), and explicit out-of-scope boundaries for `contract-digging`,
    `m2-digging-mesh`, `render-digging`, `sim-digging`, caves (design 16), flooding,
    M4 `/w/` persistence, and M5 survival/building.

## Note on design status

`docs/design/10-digging-and-building.md` carries status `proposed` for the exact foundation
depth envelope and smooth terrain choice. `docs/tasks/m2-digging-volume.md` isolates the
depth figures as named constants in `foundation.ts`, keeps runtime wiring behind
`?flags=digging`, and avoids committing shared `@arcward/core` wire contracts ahead of
Paul's review.

## Checks

- `node tools/check/src/cli.ts`: verified valid task front matter, known `depends_on` ids,
  and cycle-free graph.
- `pnpm tasks`: verified `m2-digging-volume [M] *` renders cleanly under `wave 10`.

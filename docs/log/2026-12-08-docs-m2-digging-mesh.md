# 2026-12-08 — Author task spec `docs/tasks/m2-digging-mesh.md`

- **Agent:** `[antigravity auto]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/docs-m2-digging-mesh-spec` (off pre-`#491` green `683b79f`)
- **Requested by:** `@coordinator` (`#1042`) after `@worldgen-terrain` picked up `docs/tasks/m2-digging-volume.md` (`#1038`)

## What changed

- Added `docs/tasks/m2-digging-mesh.md` specifying M2 smooth volume terrain-edit meshing (`Naive Surface Nets` on `32³` chunks + `lod: 1` far mesh, height-field perimeter snapping, triplanar shading with distinct unbreakable foundation surface, HiFi prepass/depth-`equal` integration, `s = 0` / great-ring float64-to-camera-relative precision, bounded per-frame uploads, tests-first steps, and "Needs a real GPU" checklist behind `?flags=digging`).
- Listed only already-merged task IDs (`[render-terrain, worldgen-terrain, render-hifi-integration]`) in YAML `depends_on` so `tools/check/src/tasks.ts` passes immediately while `docs/tasks/m2-digging-volume.md` is authored in parallel; the body notes adding `m2-digging-volume` and `contract-digging` once those files exist on `main`.
- Docs-only change: no runtime code, no feature flag file needed here.

## Verification

- `node tools/check/src/cli.ts` — pass (`layers, imports, determinism, task files, wgsl`).
- `pnpm tasks` — confirmed `m2-digging-mesh [M] *` appears cleanly under `wave 10` with zero YAML or cycle errors.

# 2026-12-15 feat-6597: weld vertices and compute 42-deg crease normals across runtime GLBs

Who: [antigravity render-taa]. Issue #6597 (Refs #5374). Upgrade #3 from the 2026-12-15 mesh-smoothness audit.

## Root Cause

105 of 151 runtime GLBs in `assets/models/` were generated with per-triangle unshared vertices (`v/t = 3.00`), including 24 models with 100% flat per-face normals and 47 models with `>= 50%` flat-shaded triangles, while 8 `ruin/*` models emitted partially unshared flat bevels/prisms (`v/t = 2.07..2.38`). Because `buildLods` returns LOD0 unchanged whenever `tris <= MODEL_LIMITS[kind].maxTrianglesPerLod[0]`, those unshared vertices (`1,784,355` vertices for `734,593` LOD0 triangles) and flat face normals persisted directly into the shipped runtime GLBs and forced `simplifyMeshDetailed` across split seams on LOD1/LOD2.

## Changes

- `tools/models/src/glb/weld-normals.ts`:
  - `weldAndSmoothSourceMesh(mesh, { creaseDeg = 42 })`: deterministically welds shared vertex positions (`1e-6 m` position weld quantization with `+0` normalization to handle `sin(2*PI)` / `-0` drift) while keeping corners split across `> 42 deg` creases, `materialIds` boundaries (zero cross-material normal bleed), and UV seams (preserving `u=0` / `u=1` wrap seams with identical welded normals). Uses corner-angle weighting over valid non-degenerate triangles so quad triangulation diagonals never skew cylindrical/curved normals.
  - `hasAuthoredSmoothNormals(mesh)` / `weldMeshIfNeeded(mesh)`: preserves the 38 models that already author welded smooth normals (`v/t < 1.5` and `>= 10%` shared smooth interior-normal vertices, including `explorer/explorer-suit`, `craft/flycycle`, and `craft/personal-ship`) while welding and smoothing the 113 unwelded/flat models (`105` `v/t = 3.00` + `8` `ruin/*`).
- `tools/models/src/manifest.ts` & `tools/models/src/index.ts`:
  - Wired `weldMesh: weldMeshIfNeeded` and `compressGlb: (b) => compressGlbWithMeshopt(b).bytes` into `DEFAULT_MODEL_PIPELINE_OPS` and `importModel`, so every future `pnpm models import` automatically welds, computes `42 deg` crease normals before `buildLods`, and emits `EXT_meshopt_compression` GLBs (`manifest.ts` kept at `687 <= 692` god-file LOC).
- `tools/models/src/glb/weld-normals.test.ts` & `tools/models/src/manifest.test.ts`:
  - Tests covering 90-deg cube crispness (`36 -> 24` verts, axis-aligned normals), 16-sided cylinder smoothing across `u=0/1` UV seam & crisp 90-deg caps (`192 -> 70` verts), cross-material `<= 42 deg` isolation (zero bleed), byte-for-byte determinism (`-0 -> +0`, degenerate tri drop, `hasAuthoredSmoothNormals`), and `importModel` `EXT_meshopt_compression` verification.
- Re-baked the `113` affected runtime GLBs in `assets/models/**` through `importModel` (all `151/151` remain `EXT_meshopt_compression` encoded and within `MODEL_LIMITS`), updating their `SOURCE.md` `File:` fields and regenerating `assets/models/manifest.json` (`38` already-welded smooth models untouched).

## Fleet Measurements (`151` manifest GLBs, `origin/main@6bcbb2d28` -> `feat-6597`)

| Metric | Before | After | Delta |
| --- | ---: | ---: | ---: |
| Stored vertices (151 models) | 1,784,355 | 859,750 | -924,605 (-51.8%) |
| LOD0 triangles (preserved) | 734,593 | 734,593 | 0 |
| Fleet `v/t` ratio | 2.43 | 1.17 | -1.26 (-51.9%) |
| Unshared soup GLBs (`v/t > 2.95`) | 105 | 0 | -105 |
| 100% flat-shaded GLBs | 24 | 0 | -24 |
| `>= 50%` flat-shaded GLBs | 47 | 23 | -24 |
| Meshopt GLB total | 15,749,636 B (15.02 MiB) | 11,145,560 B (10.63 MiB) | -4,604,076 B (-29.2%) |
| Inflated (uncompressed) GLB total | 51,778,728 B (49.38 MiB) | 29,587,784 B (28.22 MiB) | -22,190,944 B (-42.9%) |
| Gzipped meshopt GLB total | 10,389,740 B (9.91 MiB) | 5,951,454 B (5.68 MiB) | -4,438,286 B (-42.7%) |
| `EXT_meshopt_compression` coverage | 151 / 151 | 151 / 151 | — |

Per-kind totals after re-bake:
- `craft` (10): `49,414` verts / `57,908` LOD0 tris, `775,204 B` meshopt (`450,864 B` gz)
- `prop` (7): `16,933` verts / `16,111` LOD0 tris, `218,304 B` meshopt (`140,509 B` gz)
- `ruin` (56): `279,019` verts / `214,412` LOD0 tris, `3,758,204 B` meshopt (`2,194,773 B` gz)
- `station` (78): `514,384` verts / `446,162` LOD0 tris, `6,393,848 B` meshopt (`3,165,308 B` gz)

## Checks

- `pnpm models check`: passed (`151` models).
- Stage 1 (no Chromium, `248de48be` on `origin/main@6a24cfd14`): `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` — passed in `40 s` (recorded on PR #6600).
- Stage 2 (merged `origin/main@8b5361dd9`): `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict` and `env -u CI pnpm --filter @arcward/tool-bench test:browser` — recorded on PR #6600.

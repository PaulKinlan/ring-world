# 2026-12-15 — Feat #6577: Sculpted SmoothMeshBuilder echo-stones monolith

- **Issue:** `#6577` (`found`, `enhancement`, `size-S`, `Refs #5374`)
- **Author:** `[antigravity render-terrain]`
- **Branch:** `antigravity/feat-smooth-echo-stones`

## Goal

Replace the unshared 6-sided flat-faceted hex prism in `buildEchoStoneMesh` (`packages/render/src/echo-stones/types.ts`, previously `54` tris / `103` verts / `v/t = 1.91`) with a sculpted, seam-welded monolith reusing the existing `SmoothMeshBuilder`, `addChamferedPrismZ`, `addLatheSurface`, and `sampleBezierProfile` helpers from `packages/render/src/artifacts/lathe.ts` (read-only import; zero edits to `artifacts/`, `packages/core`, `pass.ts`, `workbench.ts`, or `echo-stones.wgsl`).

## Geometry & Winding

Preserves the exact 8-float vertex layout `(x, y, z, accent, nx, ny, nz, rough)`, height envelope `z in [0.00, 1.88] m`, grounded footprint `r <= 0.355 m`, and four shader material bands, flushing each part separately so `@interpolate(flat)` albedo/emissive stay uniform per triangle and smooth normals never bleed across material seams:

1. Grounded flared ogee base plinth (`z = 0.00..0.17 m`, `r = 0.355 -> 0.295 m`, `24` sides, `accent = 0.0`, `rough = 0.86`).
2. 12-flute chamfered monolith shaft (`z = 0.15..0.93 m`, `r = 0.295 -> 0.255 m`, `fluteDepth = 0.055`, `bevelZ = 0.04 m`, `accent = 0.0`, `rough = 0.86`).
3. Turned brass tuning collar with twin beads and concave central waist (`z = 0.90..1.09 m`, `r = 0.24 -> 0.305 -> 0.235 m`, `24` sides, `accent = 0.55`, `rough = 0.28`).
4. 12-flute beveled crystalline resonator crown (`z = 1.07..1.72 m`, `r = 0.245 -> 0.185 m`, `fluteDepth = 0.04`, `bevelZ = 0.045 m`, `accent = 1.0`, `rough = 0.22`).
5. Turned brass upper bezel ring seating the cap (`z = 1.68..1.72 m`, `r = 0.175 -> 0.20 -> 0.175 m`, `24` sides, `accent = 0.55`, `rough = 0.28`).
6. Sculpted lathed cap finial (`z = 1.705..1.88 m`, `r = 0.19 -> 0.02 m`, `24` sides, `accent = 0.2`, `rough = 0.55`).

Using `SmoothMeshBuilder` also aligns `buildEchoStoneMesh` with Arcward's canonical `frontFace: 'cw'` winding (`dot(cross(B - A, C - A), outward) > 0`, matching `artifacts` and `hero-landmarks`) instead of the legacy `pushFaceQuad` `cross(p2 - p0, p1 - p0)` winding.

## Measurements & Verification

| Metric | Before (flat hex prism) | After (`SmoothMeshBuilder`) | Budget |
| --- | --- | --- | --- |
| Triangles | `54` | `1,440` (`indexCount = 4,320`) | `<= 1,600` |
| Vertices | `103` | `1,042` | `< 65,535` |
| Verts / tri (`v/t`) | `1.91` | `0.724` | `<= 0.9` |
| Vertex buffer | `3,296 B` | `33,344 B` | — |
| Index buffer (`uint16`) | `324 B` | `8,640 B` (`% 4 === 0`) | 4-byte aligned |
| Total static VRAM | `3.54 KiB` | `41.00 KiB` (`41,984 B`) | `< 64 KiB` |
| Height (`z`) | `0.00..1.88 m` | `0.00..1.88 m` | exact parity |
| Max radius (`r`) | `0.340 m` | `0.355 m` (flared foot) | `<= 0.36 m` |
| Min triangle area | — | `5.18e-5 m²` | `> 1e-7 m²` |
| Min corner `dot(fn, vn)` | — | `0.8747` | `> 0.65` |
| `types.ts` LOC | `488` | `589` | `<= 600` |

- `pnpm --filter @arcward/render exec vitest run --project node src/echo-stones/pass.test.ts`: `1/1` file, `14/14` tests passed (`66 ms`).
- Pending Stage 1 off-GPU `pnpm check --strict --browser=none` and Stage 2 Chromium + `17/17` `@arcward/tool-bench test:browser`.

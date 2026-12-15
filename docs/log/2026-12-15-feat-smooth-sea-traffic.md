# 2026-12-15 — Feat #6661: Sculpted SmoothMeshBuilder sea-traffic vessel

- **Issue:** `#6661` (`found`, `enhancement`, `size-S`, `Refs #5374, #5375`)
- **Author:** `[antigravity wave40-builder]`
- **Branch:** `antigravity/feat-smooth-sea-traffic`

## Goal

Replace the flat-faceted `pushTri`/`pushQuad` coastal vessel builder in `packages/render/src/sea-traffic/mesh.ts` (`762` LOC, unshared `v/t = 3.000` vertices, flat plank mast, cube navigation lantern, coarse triangular sails, and 4-segment wake) with sculpted, crease-welded geometry built via `SmoothMeshBuilder`, `addLatheSurface`, and `sampleBezierProfile` (`packages/render/src/artifacts/lathe.ts`, read-only import), keeping exact `32 B` vertex layout (`posMat` + `normAux`), `matCode` conventions, `frontFace: 'cw'`, zero extra draw calls, `v/t < 1.2`, `< 32 KiB` total static VRAM (including `SEA_TRAFFIC_MAX_VESSELS * 48 B = 6,144 B` instance buffer), `<= 600` LOC, and `0` impact on `17/17` `ref-*` baselines.

## Geometry & Winding

Each material/attribute region is flushed independently so normals weld cleanly along curved surfaces without bleeding across material boundaries:

1. **Curved Flared Hull & Closed Stern Transom (`matCode = 0.0, aux = 0.0`):** `5`-station loft (`+5.5 -> -6.6 m`) sweeping to a raked bow stem (`+7.2 m`) and closed wineglass transom (`creaseDeg = 50..60`).
2. **Cambered Teak Deck & Chamfered Coachroof Cabin (`matCode = 0.0, aux = 0.35 / 0.50`):** Gunwale-matched crowned deck (`z + 0.06` center camber) and beveled deckhouse (`creaseDeg = 48..50`).
3. **Turned Tapered Mast, Collar, Boom & Ovoid Lantern Dome (`matCode = 0.0 / 0.95`):** `8`-side Bezier-lathed mast (`z = 1.32..12.56 m`) with masthead collar bead, `6`-sided tapered main boom, and `10`-side smooth ovoid dusk/night lantern dome (`z = 12.48..13.32 m`, `matCode = 0.95`, `creaseDeg = 60..70`).
4. **Curved Billowed Triangular Mainsail & Foresail Jib (`matCode = 0.45, aux = [0.1..1.0]`):** Smooth multi-station curved sail grids (port & starboard flushed independently so opposite faces never cancel smooth belly curvature, `creaseDeg = 65`).
5. **Curved 8-Station V-Shaped Kelvin Foam Wake (`matCode = 0.72, aux = [0..1]`):** Dual arched `8`-segment trailing foam ribbons at `z = 0.175..0.195 m` (`creaseDeg = 65`).

## Measurements & Verification

| Metric | Before (flat `pushTri`/`pushQuad`) | After (`SmoothMeshBuilder`) | Budget |
| --- | --- | --- | --- |
| `mesh.ts` LOC | `762` | `374` (`-388` LOC) | `<= 600` (`<= 762` cap) |
| Triangles | — | `346` (`indexCount = 1,038`) | `200 < tris <= 800` |
| Vertices | — | `311` | `v/t < 1.2` |
| Verts / tri (`v/t`) | `3.000` (unshared) | `0.899` | `< 1.2` |
| Mesh bytes (`verts + uint32 indices`) | — | `14,104 B` (`13.77 KiB`) | — |
| Total static VRAM (`mesh + 6 KiB instances`) | — | `20,248 B` (`19.77 KiB`) | `< 32 KiB` |
| Min corner `dot(fn, vn)` | `> 0.99` (unshared) | `0.7497` | `> 0.5` across all 3 corners |
| Min triangle area | — | `5.207e-3` | non-degenerate |
| Draw calls | `1` coalesced | `1` coalesced | `0` extra draw calls |

- `pnpm --filter @arcward/render exec vitest run --project node src/sea-traffic/pass.test.ts`: passed (`8/8` tests).
- Pending Stage-1 off-GPU `pnpm check --strict --browser=none` and Stage-2 Chromium `[chromium-slot]` verification.

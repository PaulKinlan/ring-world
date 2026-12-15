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
- Stage-1 off-GPU (`10f3a1fbe`): `pnpm check passed on 10f3a1fbe in 37 s` (`repo checks` `24/24` in `4.5 s`, `@arcward/render` lint `1,326` clean / typecheck / node, `@arcward/web:test:node` `474/474` / `2,893/2,893`, `bundle-budget: passed`).
- Stage-2 Chromium (`27cb33605`, merged `origin/main@f43a9092b`):
  - `pnpm check passed on 27cb33605 in 36 s` (`repo checks` `24/24` in `5.6 s`, `@arcward/web:test:node` `474/474`, targeted `@arcward/render` browser `2/2` files including `src/sea-traffic/pass.browser.test.ts` `3/3` in `45 ms`, `gpu.sea-traffic 1920x1080 high (f16=true, sw=false, drawn=16, calls=1): p50=0.0473 ms p95=0.0545 ms (n=16)`).
  - `pnpm --filter @arcward/tool-bench test:browser` (`apple · metal-3`): `17/17` passed in `21.70 s` (`ref-first-light`: `0.02%`, `ref-from-the-ridge`: `1.24%`, `ref-high-day`: `0.75%`, `ref-into-the-ground`: `0.07%`, `ref-into-the-star`: `0.17%`, `ref-long-dusk`: `0.04%`, `ref-under-the-plate`: `0.30%`).
  - Full `pnpm --filter @arcward/render test:browser`: `186 passed | 1 failed | 1 skipped (188)` / `577 passed | 1 skipped | 1 failed (579)` in `17.20 s` (`sea-traffic/pass.browser.test.ts` `3/3` in `49 ms` at `p50=0.0173 ms p95=0.0178 ms`); sole parallel-load failure `src/system-space/pass.browser.test.ts:165` (`expected 5 to be +0`) re-run alone on `27cb33605`: `1/1` file / `3/3` tests passed in `113 ms`.

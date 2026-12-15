# 2026-12-15 — Feat #6643: Sculpted SmoothMeshBuilder starship-docks landing pad

- **Issue:** `#6643` (`found`, `enhancement`, `size-S`, `Refs #5374, #5375`)
- **Author:** `[antigravity wave40-builder]`
- **Branch:** `antigravity/feat-smooth-starship-docks`

## Goal

Replace the unshared flat-shaded octagonal prism/pylon/ledge geometry in `packages/render/src/starship-docks/mesh.ts` (previously `380` tris / `1,140` unshared verts / `v/t = 3.000`) with sculpted, crease-welded geometry built via shared `SmoothMeshBuilder`, `addLatheSurface`, and `sampleBezierProfile` (`packages/render/src/artifacts/lathe.ts`, read-only import), keeping exact vertex stride (`32 B`: `posZone` + `normBand`), `frontFace: 'cw'` / `cullMode: 'back'`, zero extra draw calls, `<= 1,600` tris, `< 64 KiB` total static VRAM (including the `8 KiB` instance buffer), `v/t < 1.2`, and `0` impact on `17/17` `ref-*` baselines.

## Geometry & Winding

Each material band is flushed independently so specular glints and emissive masks stay crisp without bleeding across material boundaries:

1. **Curved Basalt-Titanium Pedestal Skirt (`zone = 0.0`, `matBand = 0.04`):** `16`-side Bezier-lathed flared skirt (`z = -0.45..+0.02`, `r = 1.18 -> 1.04`, `creaseDeg = 55`).
2. **Chamfered Brushed-Titanium Landing Deck (`zone = 0.0`, `matBand = 0.14`):** `20`-side beveled deck plating (`z = 0.016..0.064`, `r = 1.04 -> 0.945 -> 0.0`, `creaseDeg = 45`).
3. **Illuminated Touchdown Rings & Forward Docking Chevron (`zone = 0.15`, `matBand = 0.35`):** `16`-side outer & `12`-side inner raised beveled annular rings (`z = 0.060..0.074`) plus chamfered `+x` directional chevron inlays (`creaseDeg = 48..55`).
4. **Four Tapered Landing Pylons & Ovoid Beacon Domes (`zone = 0.30`, `matBand = 0.04 / 0.55`):** `8`-side curved tapered corner pylon struts (`z = 0.018..0.36`, `creaseDeg = 55`) crowned with smooth Bezier ovoid beacon domes (`z = 0.355..0.492`, `creaseDeg = 65`).
5. **Four Stacked Holographic Toroidal Funnel Rings (`zone = 0.55..1.00`, `matBand = 0.88..0.98`):** Closed `16 x 5` welded curved toroids (`z = 0.53..2.64`, `creaseDeg = 82`).

## Measurements & Verification

| Metric | Before (flat oct/box) | After (`SmoothMeshBuilder`) | Budget |
| --- | --- | --- | --- |
| Triangles | `380` | `1,440` (`indexCount = 4,320`) | `<= 1,600` |
| Vertices | `1,140` | `877` | `v/t < 1.2` |
| Verts / tri (`v/t`) | `3.000` | `0.609` | `< 1.2` |
| Mesh bytes (`verts + uint32 indices`) | `41,040 B` (`40.08 KiB`) | `45,344 B` (`44.28 KiB`) | — |
| Total static VRAM (`mesh + 8 KiB instances`) | `49,232 B` (`48.08 KiB`) | `53,536 B` (`52.28 KiB`) | `< 64 KiB` |
| Min corner `dot(fn, vn)` | `> 0.99` (unshared) | `0.7441` | `> 0.5` across all 3 corners |
| Min triangle area | — | `3.567e-4` | non-degenerate |
| Draw calls | `1` coalesced | `1` coalesced | `0` extra draw calls |

- `pnpm --filter @arcward/render exec vitest run --project node src/starship-docks/pass.test.ts`: passed (`6/6` tests).
- Pending Stage-1 off-GPU `pnpm check --strict --browser=none` and Stage-2 Chromium `[chromium-slot]` verification.

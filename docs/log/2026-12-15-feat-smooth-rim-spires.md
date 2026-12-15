# 2026-12-15 — Feat #6635: Sculpted SmoothMeshBuilder rim-spires landmark mesh

- **Issue:** `#6635` (`found`, `enhancement`, `size-S`, `Refs #5374, #5375`)
- **Author:** `[antigravity wave40-builder]`
- **Branch:** `antigravity/feat-smooth-rim-spires`

## Goal

Audit the remaining procedural landmark/prop mesh builders in `packages/render/src/` (`signal-cairns`, `landing-beacons`, `builders-gate`, `shelter-hearth`, `rim-spires`, `artifacts`). `signal-cairns`, `landing-beacons`, `builders-gate`, and `shelter-hearth` render analytical billboards/quads in WGSL, and `artifacts` already uses `SmoothMeshBuilder` (`lathe.ts`). `packages/render/src/rim-spires/mesh.ts` was the remaining custom flat-shaded builder (`RimMeshBuilder`), emitting unshared per-triangle vertices (`v/t = 3.0`), 2-quad wall curtain panels, boxy 4-quad trapezoidal buttresses, 4-face pyramidal spill-mountain spires, rectangular collar strips, and coarse 4-segment cloud caps.

Replace `RimMeshBuilder` in `packages/render/src/rim-spires/mesh.ts` with `SmoothMeshBuilder` (`packages/render/src/artifacts/lathe.ts`, read-only import) while preserving exact vertex stride (`32 B`: `posZone` + `normBand`), zero extra draw calls, `frontFace: 'cw'` / `cullMode: 'back'`, and clean per-material flushes for `rim-spires.wgsl`.

## Geometry & Winding

Each material band is flushed independently so smooth specular highlights weld cleanly within curved assemblies without bleeding across material boundaries:

1. **Swept Containment Curtain & Crest Cornice (`zone = 0.12..0.18`, `matBand = 0.08 / 0.22`):** `9 x 6` curved wall curtain with gentle vertical arch ribs (`creaseDeg = 55`) topped by a rounded overhanging sunlit crest cornice (`creaseDeg = 48`).
2. **Lofted Arched Flying-Buttress Ribs (`zone = 0.15`, `matBand = 0.08 / 0.22`):** Central hero pier (`6 x 6`) and twin flank piers (`5 x 5`) lofted with smooth elliptical cross-sections, concave buttress taper (`yFront`), and domed crown caps.
3. **Contoured Tension Collar Bead Moldings (`zone = 0.22`, `matBand = 0.22`):** Three rounded 5-station horizontal molding beads along `z in {0.46, 0.74, 0.93}` (`creaseDeg = 60`).
4. **Organic Sculpted Spill-Mountain Spires (`zone = 0.48`, `matBand = 0.35 / 0.58`):** Three sinuous multi-station alpine massifs (`10` hero / `8` flank cross-section cols) with deterministic harmonic couloir ridges, wide alluvial talus aprons (`t in [0, 0.44]`), and concave alpine horn crests converging cleanly to their peaks (`t in [0.44, 1.0]`).
5. **Sculpted Lenticular Cloud-Shelf Caps (`zone = 0.86 / 0.94`, `matBand = 0.90`):** Dual 10-span closed lenticular cloud pillows (`8`-station airfoil cross-sections with scalloped billows and feathered tips, `creaseDeg = 72`).

## Measurements & Verification

| Metric | Before (`RimMeshBuilder`) | After (`SmoothMeshBuilder`) | Budget |
| --- | --- | --- | --- |
| Triangles | `142` | `1,150` (`indexCount = 3,450`) | `<= 1,600` |
| Vertices | `426` | `903` | `v/t < 1.2` |
| Verts / tri (`v/t`) | `3.000` | `0.785` | `< 1.2` |
| Static VRAM (`verts + uint32 indices`) | `15,336 B` (`14.98 KiB`) | `42,696 B` (`41.70 KiB`) | `< 48 KiB` (`<= 64 KiB`) |
| Min corner `dot(fn, vn)` | — | `0.8235` | `> 0` (all 3 corners > `0.5`) |
| Min triangle area | — | `2.594e-4` | non-degenerate |
| Draw calls | `1` coalesced | `1` coalesced | `0` extra draw calls |

- `pnpm --filter @arcward/render exec vitest run --project node src/rim-spires/pass.test.ts`: passed (`5/5` tests).
- Pending Stage-1 off-GPU `pnpm check --strict --browser=none` and Stage-2 Chromium `[chromium-slot]` verification.

# 2026-12-15 — Feat #6653: Sculpted SmoothMeshBuilder sky-flocks glider

- **Issue:** `#6653` (`found`, `enhancement`, `size-S`, `Refs #5374, #5375`)
- **Author:** `[antigravity wave40-builder]`
- **Branch:** `antigravity/feat-smooth-sky-flocks`

## Goal

Replace the `24`-triangle flat-shaded diamond bird silhouette in `packages/render/src/sky-flocks/mesh.ts` (previously `72` unshared verts / `v/t = 3.000`) with a sculpted, crease-welded soaring glider built via `SmoothMeshBuilder` (`packages/render/src/artifacts/lathe.ts`, read-only import), keeping the exact `32 B` vertex layout (`posWing` + `normAccent`), smooth `wingMask` (`0..1`), `frontFace: 'cw'` / `cullMode: 'back'`, zero extra draw calls, `v/t < 1.2`, `< 32 KiB` total static VRAM (including `SKY_FLOCK_MAX_BIRDS * 48 B = 18,432 B` instance buffer), and `0` impact on `17/17` `ref-*` baselines.

## Geometry & Winding

Each anatomical assembly is flushed independently with angle-weighted crease-aware normals:

1. **Aerodynamic Teardrop Fuselage (`wingMask = 0.0`, `accent = 0.10..0.42` dorsal / `0.025..0.10` ventral):** `7`-station `8`-sided oval body loft (`x = -0.25..+0.34`) converging cleanly to tail root apex (`-0.27`) and pointed beak apex (`+0.39`, `creaseDeg = 65`).
2. **Cambered Swept Gull Wings (Left & Right, `wingMask = 0.05 -> 1.0`):** `4`-station `6`-point closed airfoil cross-section (rounded leading nose -> cambered upper foil -> crisp trailing edge -> hollowed under-camber belly) tapering into swept dark primary wingtips (`y = ±0.50`, `accent = 0.88`, `creaseDeg = 62`).
3. **Sculpted Forked Soaring Tail Fan (`x = -0.21..-0.40`, `wingMask = 0.0`, `accent = 0.30..0.62`):** Welded `5`-ray closed slender wedge ribbon across root -> cambered mid -> forked tail tips (`creaseDeg = 55`).

## Measurements & Verification

| Metric | Before (flat 24-tri) | After (`SmoothMeshBuilder`) | Budget |
| --- | --- | --- | --- |
| Triangles | `24` | `228` (`indexCount = 684`) | `<= 600` (`<= 1,600`) |
| Vertices | `72` | `168` | `v/t < 1.2` |
| Verts / tri (`v/t`) | `3.000` | `0.737` | `< 1.2` |
| Mesh bytes (`verts + uint32 indices`) | `2,592 B` (`2.53 KiB`) | `8,112 B` (`7.92 KiB`) | — |
| Total static VRAM (`mesh + 18 KiB instances`) | `21,024 B` (`20.53 KiB`) | `26,544 B` (`25.92 KiB`) | `< 32 KiB` |
| Min corner `dot(fn, vn)` | `> 0.99` (unshared) | `0.8384` | `> 0.5` across all 3 corners |
| Min triangle area | — | `1.020e-4` | non-degenerate |
| Draw calls | `1` coalesced | `1` coalesced | `0` extra draw calls |

- `pnpm --filter @arcward/render exec vitest run --project node src/sky-flocks/pass.test.ts`: passed (`8/8` tests).
- **Stage-1 off-GPU check (`0` Chromium):** `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` -> `pnpm check passed on fd477bd41 in 50 s` (`repo checks` `24/24` in `5.7 s`, affected `@arcward/render` + `@arcward/web` `474/474` files / `2,893/2,893` tests, `bundle-budget: passed`).
- **Stage-2 real-GPU check (`origin/main@a7fbcef05` merged, identical code commit `4ed6a83c3`):**
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict`: `pnpm check passed on 4ed6a83c3 in 43 s` (`repo checks` `24/24` in `4.6 s`, `@arcward/render:test:node` `340/340`, `@arcward/web:test:node` `474/474`, `sky-flocks/pass.browser.test.ts` `4/4` in `57 ms` at `p50=0.0428 ms p95=0.0463 ms` `1920x1080 high f16=true drawn=57 calls=1`).
  - Full `@arcward/render:test:browser`: `187 passed | 1 skipped (188)` files / `578 passed | 1 skipped (579)` tests in `16.88 s` (`0` reruns; `sky-flocks/pass.browser.test.ts` `4/4` in `71 ms`, `p50=0.0112 ms p95=0.0122 ms`).
  - `@arcward/tool-bench test:browser` (`apple · metal-3`): **`17/17` passed in `20.41 s`** (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.52%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.30%`).

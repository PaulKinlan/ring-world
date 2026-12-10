# 2026-12-10 — `perf-4722-retina-cdlod-cap` (`Refs #4722`, candidate #1)

- **Tool / Model:** Antigravity (`render-post`, `opus-5.5-high`)
- **Issue:** Refs `#4722` (MacBook Retina `gpu.prepass` and coalesced `gpu.terrain`)
- **Branch:** `antigravity/perf-4722-retina-cdlod-cap` (off `origin/main` `e29ad3949`)
- **Approved scope:** candidate #1 from the read-only audit (board `#11745`, greenlit in `#11746`). Candidate #2 (stride-2 coarse mesh from L4) is held until paired ABA numbers for #1 exist.

## Why (audit summary)

I took the `#4575` pixel-cap A/B (`docs/log/gpu/2026-12-10-perf-4575-macbook-retina-pixel-cap.json`: 3.69 -> 5.18 Mpx, +40% pixels) and fitted `T = fixed + a * Mpx` to each pass. The pixel jump moves `gpu.terrain` by only +17-26% and `gpu.prepass` by +19-23%. The fit gives these resolution-independent (geometry) costs:

| Scene | `gpu.terrain` fixed | `gpu.prepass` fixed |
| --- | --- | --- |
| great-bare | ~1.14 ms | ~0.54 ms |
| coastal | ~1.14 ms | ~0.72 ms |
| into-the-ground | ~2.72 ms | ~0.88 ms |

So most of the Retina terrain cost is geometry, which explains why the fragment-side varying packs (`#4727`, `#4729`) measured neutral.

`computeLodMultiplier('high')` derived C from the internal viewport height and capped it at 4.45. Retina (`vh = 1518`) therefore hit the cap while 1080p used 3.854. Tile count scales as C^2, so Retina drew about 35-44% more terrain triangles than 1080p. Each of those triangles is transformed by the heavy `computeTerrainVert` in the prepass, the color pass and the shadow cascades.

## What changed

1. **`packages/render/src/terrain/select.ts`:**
   - New exported constant `HIGH_LOD_REFERENCE_HEIGHT_PX = 1080`.
   - The `high` branch of `computeLodMultiplier` now computes its focal length from `min(viewportHeight, 1080)`. Above 1080 px, higher-DPR internal buffers keep 1080p's angular geometric density (outer-ring quads at about 4.5 px, against `targetQuadPx = 8`).
   - Narrow-FOV zoom still raises C up to the existing 4.45 cap (5.0 when flying), and the flying extension is unchanged.
   - Every viewport <= 1080 px is bit-identical, at any FOV or altitude. The `low` tier is unchanged.
   - The WASM selector receives `baseLodC` from this function, so the WASM and TS selection paths stay consistent.
2. **`packages/render/src/terrain/select.test.ts`:** new `describe` with 3 tests:
   - Bit-identity against a verbatim copy of the pre-#4722 formula for `vh` in `[1..1080]` x 6 FOVs x 4 altitudes. Also checks that the low tier is untouched.
   - Viewports from 1081 to 2880 px reuse the 1080p C, on the ground and in flight. Legacy Retina hit 4.45 and the new value is lower. Narrow-FOV zoom at 1518 equals zoom at 1080 and still exceeds the base C. C is monotonic non-decreasing in viewport height.
   - On the 3 Retina bench cameras, `selectTiles` at `vh = 1518` returns exactly the 1080p tile set. Triangle count is <= 0.75x the pre-#4722 Retina counts, and the CDLOD neighbour level delta stays <= 1.

## Measured off-GPU (`selectTiles`, `debugRing()`, fov 1.2, aspect 1.6, frustum-culled, `high`)

| Camera | Pre-#4722 Retina (C=4.45 / 4.726 flying) | Now (`vh = 1518`) | Triangles |
| --- | --- | --- | --- |
| walk `h = 1.7 m`, pitch 0.05 | 221 tiles (147 fine / 74 coarse), 1.450M tris | 163 tiles (109 / 54), 1.073M tris | **-26.0%** |
| coastal `h = 14 m`, pitch -0.16 | 236 tiles (162 / 74), 1.581M tris | 166 tiles (112 / 54), 1.099M tris | **-30.5%** |
| alt175 `h = 175 m`, pitch 0.07 | 274 tiles (188 / 86), 1.834M tris | 208 tiles (134 / 74), 1.337M tris | **-27.1%** |

Fine tile = 64x64 quads x 2 + 4 skirts = 8,704 tris. Coarse (L >= 6 on `high`) = 2,304 tris. The saving applies to every terrain draw (prepass, color and shadows) and also lowers resident tile and upload pressure.

## Verification

### Off-GPU (draft push / Part-1 audit)
- `biome check packages/render/src/terrain/`: clean.
- `tsc -p packages/render/tsconfig.json --noEmit`: 0 errors.
- `vitest --project node src/terrain/select.test.ts --repeats 5`: **15/15 tests PASS**.
- `pnpm check --browser=none`: **PASS in 26 s**:
  - 17/17 repo checks.
  - `@arcward/render:test:node`: **294/294 files, 2,083/2,083 tests**.
  - `@arcward/web:test:node`: **269/269 files, 1,532/1,532 tests**.
  - `@arcward/web:build`: PASS.

### Real Apple Metal 3 (`[gpu-lock]` pending)
- Paired 5x5 ABA `pnpm bench --headless` on `macbook-great-bare-high`, `macbook-coastal-high` and `macbook-into-the-ground-high`, recording `gpu.terrain`, `gpu.prepass`, `gpu.shadows` and the total. Also `great-noon-walk` (1080p), which should be unchanged.
- `terrain/pass.browser.test.ts`: golden at 128x72 is unchanged by construction; also run the fly-path crack/hole test.
- Full `pnpm check`.

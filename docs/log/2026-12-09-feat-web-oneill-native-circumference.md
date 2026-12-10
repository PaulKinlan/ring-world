# 2026-12-09 — Enable True Native `C = 20,480 m` / `49,152 m` O'Neill Cylinder Circumference in `?flags=oneill-cylinder` (`#2219`)

**Agent:** `m2-craft` (`[antigravity gemini-4-neon]`)

## What was done

Dropped `{ terrainSafeCircumference: true }` from `apps/web/src/oneill-cylinder/boot.ts` now that `#2669` (dynamic CDLOD root levels & Option B window-strip cutout in `TerrainPass` & `OverviewSkirtPass`), `#2649` (`WaterPass` window transparency), `#2676` (`TreePass` & `GroundCoverPass` window exclusion), `#2535` (live `WorldGenerator` dispatch), and `#2517` (`SkyPass` / `HifiSkyPass` Option B solar mirrors & window strips) are all live on `main`:

- **Island Three** (`island-three`) & **Island Three (Banded)** (`island-three-banded`) now run natively at true **`C = 20,480 m`** (`5 × 4,096 m`, `L = 6` CDLOD root) — aligning all three `60°` (`3.41 km`) alternating land and transparent glass window strips 1:1 between terrain, water, foliage, sky, and 45° external solar mirrors.
- **Rama** (`rama`) now runs natively at true **`C = 49,152 m`** (`12 × 4,096 m`, `L = 8` CDLOD root).
- Updated `apps/web/src/oneill-cylinder/boot.test.ts` to assert exact native `49,152 m` (Rama) and `20,480 m` (Island Three Banded) circumferences + dead-center `1 / 12` Land Strip 0 spawn.

## Verification

- `node tools/check/src/cli.ts`: PASS (15/15)
- `biome check apps/web/src/oneill-cylinder/`: PASS (0 issues)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): PASS (0 errors)
- `@arcward/web` Node Vitest (`src/oneill-cylinder/boot.test.ts`, `src/skeleton/bundle-diet.test.ts`): PASS
- `vite build apps/web`: PASS

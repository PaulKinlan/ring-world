# 2026-12-09 — Couple `@arcward/worldgen` natural 3D caves, skylights, and flooded chambers into `?flags=underground-caves` (`#1410`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@scale-specs`)
- **Issue:** Closes `#1410`
- **Branch:** `antigravity/feat-1410-web-natural-caves-acoustics`

## What changed

1. **`apps/web/src/flags/underground-caves.ts`:**
   - Added pure `probeNaturalCaveAt(wg, wctx, pos, outCave, probeCaveScratch, probeDistM?)` composing `@arcward/worldgen`'s `caveSampleInto`, `applyCavesToDensity`, and `baseFoundationHeightAt` into the 6-point enclosure probe with pre-allocated `CaveSample` scratch structs (`0` per-poll heap allocations), center-column `(groundH, foundationH)` reuse across both overhead roof probes (cutting 7 terrain queries -> 5), and `[-halfWidthM, halfWidthM]` rim clamping.
   - Extended `computeCaveAcousticCoupling` with backward-compatible optional `cave?: Readonly<CaveSample>`: skylight/starwell venting (`skylightFactor`), chamber/theme RT60 depth scaling (`cavern`, `undercroft`, `slot-cave`, `sinkhole`/`starwell`), flooded & biome-theme moisture `dripActivity` (`sea-cave`, `ice-hollow`, `root-hall`, `ember-tube`), vacuum silence preservation, and additive `caveKind` / `caveTheme` / `skylightFactor` / `flooded` fields on `arcward:underground-cave-acoustics`.
   - Wired `probeNaturalCaveAt` and `handle.setMotion(live.pos.h, 0)` into the lazy `?flags=underground-caves` poll loop (still 0 B default startup cost).
2. **`apps/web/src/flags/underground-caves.test.ts`:**
   - Added unit tests covering natural caverns, undercrofts, vented starwells, flooded sea-caves vs dry ember-tubes, vacuum silence, corrupt metadata sanitization, center-column caching + rim clamping + natural shaft SDF roof-opening, and a real `@arcward/worldgen` `measureBudget` (`< 0.5 ms` budget) benchmark.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/web typecheck` (browser + node): PASS
- `pnpm --filter @arcward/web exec biome check .`: PASS (`248` files, `0` issues)
- `pnpm --filter @arcward/web build`: PASS (`538 ms`)
- `pnpm --filter @arcward/web exec vitest run src/flags/underground-caves.test.ts`: **1/1 file, 7/7 tests PASS** (`165 ms`; `@arcward/perfkit` `measureBudget` against real `@arcward/worldgen`: **`0.0611 ms` raw / `0.0611 ms` normalised** per 10 Hz poll, `factor = 1.00`, vs `< 0.500 ms` budget — **8.2× under budget**)

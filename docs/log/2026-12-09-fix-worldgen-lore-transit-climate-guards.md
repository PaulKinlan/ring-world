# 2026-12-09 — Harden `@arcward/worldgen` lore, transit, and climate guards

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Scope:** `packages/worldgen/src/lore/{history,inscriptions,lore.test}.ts`, `packages/worldgen/src/transit/{lattice,route,wasm/runtime,transit.test}.ts`, and `packages/worldgen/src/climate/{climate,wasm/index,climate.test}.ts` (100% disjoint from all open PRs and swarm claims).

## What changed

1. **`packages/worldgen/src/lore/{history,inscriptions}.ts`**:
   - Guard nullish `spec` in `generateRingHistory()` and nullish `ctx`/`ctx.spec`/`history` (`RangeError`) in `generateSiteInscription()`.
   - Guard non-bigint `ctx.spec.seed`, missing/non-array `history.events` / `opts.landmarks`, and missing `history.glyphs` entries.
   - Replace raw `dsqrt(ds * ds + du * du)` with overflow-safe `safeDist2D(ds, du)` in `findNearestLandmark()`'s lattice fallback.
   - Guard nullish `inscription` (`RangeError`), nullish `decodedSet`, non-array `concepts`, and non-finite `distanceKm` in `decodeInscription()`.
2. **`packages/worldgen/src/transit/{lattice,route,wasm/runtime}.ts`**:
   - Guard nullish `ctx`/`ctx.spec` across `getTransitLayout()`, `ringPosFromAbs()`, `stationById()`, `stationsNear()`, and `findTransitRoute()`.
   - Guard non-finite/non-positive `ctx.builderPeriodS` and non-bigint `spec.seed` / non-string `spec.gen` in `getTransitLayout()`.
   - Use overflow-safe `safeHypot()` in `slopeAtAbs()` and across all A* distance/heuristic calculations in `route.ts`, and cap `brokenPenalty` at `1e300` to prevent `circ * 64 = Infinity` wedging A* on extreme rings.
   - Validate nullish `ctx`/`layout`/`outS`/`outU`, array-ness of layout row tables, and finite row entries in `transit/wasm/runtime.ts`.
3. **`packages/worldgen/src/climate/{climate,wasm/index}.ts`**:
   - Validate nullish `ctx`/`ctx.spec`/`out`/`heights` (`RangeError`) across `ringClimate()`, `climateInto()`, `marchRow()`, and `marchAcross()`.
   - Optional-chain `spec.light` / `spec.atmosphere` in `ringSeaLevelTemp()` and guard degenerate `circumferenceM`/`widthM`/`builderPeriodS`/`waterLevelM` in `ringClimate()`.
   - Validate nullish `ctx`/`kRow`/`kU`/`g`/`out` and non-finite step constants in `climate/wasm/index.ts`.

## Checks run

- `node tools/check/src/cli.ts`: PASS (including determinism rules).
- `tsc -p packages/worldgen/tsconfig.json --noEmit`: PASS.
- `biome check` on all 10 touched files: PASS (0 errors).
- Vitest `@arcward/worldgen` (`lore`, `transit`, `climate` unit + golden + wasm suites): PASS (all goldens bit-exact).

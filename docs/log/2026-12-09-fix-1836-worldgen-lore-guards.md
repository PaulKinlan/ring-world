# 2026-12-09 — Fix `#1836` (`@arcward/worldgen` lore `ts0` overflow, invalid landmarks/bearing, and unknown light/style/concept fallbacks)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Issue:** `#1836`
- **Branch:** `antigravity/fix-1836-worldgen-lore-guards`

## What changed

1. **`packages/worldgen/src/lore/inscriptions.ts`:**
   - Added `safeAbsS()` preserving exact `floorMod(ts0 * TILE_BASE_M + s, C)` on finite inputs (100% golden parity) while falling back to component-wise wrapping on extreme finite `ts0` (`1e308`).
   - Added `safeDist2D()` (pure `@arcward/detmath` `dsqrt` scaling) and validated finite landmark coordinates in `findNearestLandmark()`, falling back to the deterministic vault/station lattice when all passed landmarks are invalid instead of leaving `distM = Infinity` and setting `bearing = 'spinward'` alongside `distanceKm = 0`.
   - Guarded `Number.isFinite(nearest.distM) && nearest.distM > 450`, coerced non-string `siteId` / nullish `pos`, added a `default: return 'vault'` fallback in `targetConcept()`, and guarded `Object.hasOwn(CONCEPT_LABELS, concept)` in `decodeInscription()`.
2. **`packages/worldgen/src/lore/history.ts` & `packages/worldgen/src/lore/glyphs.ts`:**
   - Added safe `default` fallbacks in `lightFailureEvent(spec.light?.kind, ...)` and `buildStyleFrame(styleFamily, ...)` so malformed runtime fields never push `undefined` into `history.events` or crash `strokeDistance()`.
3. **`packages/worldgen/src/lore/lore.test.ts`:**
   - Added deterministic regression coverage for extreme `ts0 = 1e308`, malformed/non-finite landmarks, unknown feature kinds, prototype/unknown concepts in `decodeInscription()`, unknown `spec.light.kind`, and unknown `styleFamily`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/worldgen typecheck`: **PASS**
- `pnpm --filter @arcward/worldgen exec biome check .`: **PASS** (`269` files, `0` errors, `0` warnings)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/lore/`: **PASS** (`2/2` files, `5/5` tests including `golden.test.ts`)
  - `generateRingHistory`: `56.06 us/call` (budget `250 us`)
  - `generateSiteInscription`: `3.25 us/call` (budget `50 us`)

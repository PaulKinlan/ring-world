# 2026-12-09 — Fix #2074: web/audio world-probe, builders-hall, a11y-bridge, and moments guards

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Issue:** #2074
- **Scope:** `apps/web/src/audio/{world-probe,builders-hall,a11y-bridge,moments}.{ts,test.ts}`

## Changes
1. **`apps/web/src/audio/world-probe.ts`:**
   - Added `safeSNorm()` wrapping `ts0` modulo `circM / TILE_BASE_M` and `s` modulo `circM` when `ts0 * TILE_BASE_M + s` overflows float64, preventing `NaN` `sNorm` from being passed into `queries.climateAt()`.
   - Guarded `safeWater()` against nullish/non-object returns, guarded `probeWorldAcoustics()` against nullish `spec`/`pos`/`queries`, and validated `Array.isArray(nearby)` + finite `feat.pos` in the `featuresNear` loop.
2. **`apps/web/src/audio/builders-hall.ts`:**
   - Fixed `refreshSiteNeighborhood()` float64 overflow on extreme `pos.ts0` (`1e308`) by wrapping `pos.ts0` and `pos.s` modulo ring tile count when `absS(pos)` is non-finite so `ts: NaN` is never passed to `modelSitesFor()`.
   - Isolated all 4 query callbacks (`modelSitesFor`, `stationsNear`, `caveEntrancesNear`, `sampleCave`) in `try/catch` and validated `Array.isArray(...)` returns and finite `out.carveM`.
   - Guarded `computeBuildersHallResonance()` against nullish `input`/`spec`/`spec.atmosphere`.
3. **`apps/web/src/audio/a11y-bridge.ts`:**
   - Rejected `Array.isArray(raw)` in `normalizeAudioA11yPreferences()`.
   - Guarded non-object `opts`, isolated throwing `onChange()` subscriber callbacks, and isolated each `removeEventListener` call in `stop()`.
4. **`apps/web/src/audio/moments.ts`:**
   - Guarded nullish `tracker`/`sample`, and rebased `lastDawnMs` / `lastDiscoveryMs` on backward wall-clock jumps (`now < last*Ms`) so clock adjustments never permanently lock out dawn or discovery stings.
5. **Tests (`world-probe.test.ts`, `builders-hall.test.ts`, `a11y-bridge.test.ts`, `moments.test.ts`):**
   - Added regression tests covering all guards above.

## Verification
- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS
- `./node_modules/.bin/biome check` on all 8 files: PASS (`0` issues)
- `./node_modules/.bin/vitest run --root apps/web --project node src/audio/{world-probe,builders-hall,a11y-bridge,moments}.test.ts`: **4/4 files, 17/17 tests PASS**
- `./node_modules/.bin/vite build apps/web`: PASS (`664 ms`)

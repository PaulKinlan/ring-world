# 2026-12-10 — `@arcward/worldgen` Caves, Overview & Terrain Hardening

Tool / model: `[antigravity gemini-4-neon]`
Branch: `antigravity/feat-worldgen-terrain-overview-caves-hardening`

## What I did

Hardened three closely related `@arcward/worldgen` subsystems (`packages/worldgen/src/{caves,overview,terrain}/**`) in one cohesive PR:

1. **Caves (`caves/{profiles,entrances,sdf}.ts`):**
   - Fixed a real prototype-leak bug in `resolveGeneratorCaveProfile()` where prototype keys (`'toString'`, `'constructor'`, `'__proto__'`, `'valueOf'`) resolved `Object.prototype` functions instead of neutral fallback profiles, via `typeof === 'string'` + `.trim().toLowerCase()` + `Object.hasOwn`.
   - Normalized trimmed mixed-case generator IDs in `hasCuratedCaveProfile()`, `resolveGeneratorCaveProfile()`, and `optionBCaveWindowPairCount()` (preserving original trimmed case on unknown/future fallback IDs).
   - Exported `MAX_CAVE_OPTION_B_PAIRS = 12`, capped Option B band pairs, honored explicit Option A (`bands < 2 -> 0`), and rejected array `spec` inputs.
   - Exported overflow-safe `wrapCaveAbsS(ts0, s, circumferenceM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`) and wired it into `isCavePosInOneillWindow()`.
   - Guarded `caveEntrancesNear()`, `queryNearbyCaveEntrances()`, `caveSampleInto()`, `caveSampleIntoWithWasm()`, `applyCavesToDensity()`, and `evalCaveColumnDensitiesInto()` against array/non-object contexts, positions, `out` buffers, and non-`Float64Array` column buffers (`Object.hasOwn` on `isRingContextObj`, `try/catch` around `ringContext`).

2. **Overview (`overview/{profiles,overview}.ts`):**
   - Exported `MAX_OVERVIEW_OPTION_B_PAIRS = 12`, normalized trimmed mixed-case generator IDs in `resolveOverviewOptionBBandPairs()`, `hasCuratedOverviewProfile()`, and `resolveOverviewProfile()`, and rejected array `spec`/`ctx` inputs across `profiles.ts` and `overview.ts`.
   - Made `isOverviewTexelInOptionBWindow()` overflow-safe on extreme `x` and subnormal `width`, and guarded `overviewTexelCoords()` against non-finite overflow and `-0`.

3. **Terrain (`terrain/{raycast,tile,ground}.ts`):**
   - Rejected array `ctx`/`ctx.spec`/`from`/`key` and non-numeric/string `dir` in `raycastGround()`, `generateTile()`, `ringV1GroundFor()`, and `groundFor()`.
   - Guarded non-finite `ctx.maxPossibleHeightM` in `raycastGround()` (preventing 200k-step upward ray stalls) and non-finite `cMid` inside the bisection loop; normalized `-0 -> 0` on hit coordinates and `distM`.

4. **Tests (`caves/caves-v2.test.ts`, `overview/profiles.test.ts`, `terrain/guards.test.ts`):**
   - Added unit regression tests covering all prototype-key, Option B pair cap, extreme `ts0 = 1e305` wrap, subnormal width, NaN sky ceiling, string `dir`, array/malformed input, and non-`Float64Array` guard paths.

## Checks & measurements

- `./node_modules/.bin/biome check` (`11` touched TS files): **0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/caves/ src/overview/ src/terrain/`: **21/21 passed (1 skipped picture snapshot), 107/107 PASS in `5.11 s`**
  - `caves-wasm` 18^3 chunk: `0.243 ms` norm (`5.35x` speedup)
  - `cpu.caves.queryNearbyCaveEntrances`: `0.0518 ms` norm (`< 0.5 ms` CI cap)
  - `overview-profiles` 4,000 lookups: `0.513 ms` norm (`< 20 ms` CI cap)
  - `overview-wasm`: `6.22x`–`16.86x` speedup across all ring presets
  - `terrain-wasm`: `4.47x`–`16.22x` speedup; `raycastGround = 1.495 ms`, `sweepCapsule = 0.142 ms`

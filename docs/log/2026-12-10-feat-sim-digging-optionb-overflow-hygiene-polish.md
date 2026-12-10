# 2026-12-10 — `packages/sim/src/digging`: Defaulted Option B glass-hull guard, overflow-safe `ts0` wrap, non-finite site safety & snapshot DoS/prototype hardening

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-digging-optionb-overflow-hygiene-polish`
- **Scope:** `packages/sim/src/digging/{excavation.ts,state.ts,system.ts,edit-log.ts,public.ts,excavation.test.ts}`

## What changed
1. **Defaulted Option B `oneill-banded-v1` glass-hull protection, overflow-safe `ts0` wrap & site safety (`excavation.ts`, `public.ts`):**
   - Widened `resolveDigOptionBBandPairs` (and `isDigPosOnOptionBWindow` / `evaluateDigSiteSafety`) to accept optional `generator` and normalize omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `'oneill-banded-v1'` to `3` pairs (`3L+3W`), while keeping explicit Option A (`bands < 2`) and open rings at `0`.
   - Exported overflow-safe `wrapDigAbsS(pos, C)` (wrapping `ts0` and `s / TILE_BASE_M` modulo `C / TILE_BASE_M` independently) and `wrapDigDeltaS(a, b, C)` (fast-path `deltaPosS` on canonical range, modular wrap fallback on huge `ts0 = 1e308` or non-quantized circumferences).
   - Fixed `isDigPosOnOptionBWindow` so huge `ts0` (`1e308`) or non-finite `margin` can no longer overflow to `NaN` and bypass glass-bay protection.
   - Fixed `evaluateDigSiteSafety` so nullish, array, prototype-only, or non-finite `pos` (`h = NaN` / `u = NaN`) cannot bypass bedrock and rim-wall bounds checks (`{ allowed: false, reason: 'invalid-ring' }`).
   - Guarded nullish `pos` in `evaluateDigExcavationYield`, nullish `out` in `evaluateDigStabilityInto`, and normalized whitespace/casing of `ring.generator` in `classifyDigStratum`.
2. **Overflow-safe reach checks & nullish `world`/`opts`/`patch` guards (`state.ts`, `system.ts`):**
   - Switched `applyDigOpInternal` reach distance from raw `deltaPosS` to overflow-safe `wrapDigDeltaS` and guarded nullish `world`, `world.view.pos`, `opts`, and array `op.centre`.
   - Guarded `diggingEnabled`, `peekDiggingState`, `setDigBrush`, `applyDigOp`, and `applyDigAtView` against nullish `world`/`patch`/`opts`.
3. **Snapshot prototype & DoS cap hardening (`edit-log.ts`, `public.ts`):**
   - Exported `MAX_DIG_SNAPSHOT_CHUNKS = 4_096` and enforced `Object.hasOwn` on `version`/`chunks` plus the chunk-count bound in `stageDigSnapshot`.
4. **Regression tests (`excavation.test.ts`):**
   - Added unit coverage for defaulted `oneill-banded-v1` glass-bay rejection (including live `applyDigOp`), `ts0 = 1e308` & multi-ring-wrapped glass bay detection, non-finite/prototype `pos` rejection, case/whitespace stratum classification, nullish `world`/`opts`/`patch` safety, and prototype/oversized snapshot `RangeError` enforcement.

## Verification & measurements
- `./node_modules/.bin/biome check packages/sim/src/digging/`: **8 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/digging/`: **2/2 files, 25/25 PASS**
  - `evaluateDigStabilityInto`: `0.031 us/call` (budget `50 us`)
  - `digging.tick idle`: `0.02 us/tick` (budget `<= 10 us`)
  - `dig apply warm (r=2m)`: `0.13 ms` (budget `<= 2.5 ms`)
- `./node_modules/.bin/vitest run --root apps/web --project node src/digging/`: **3/3 files, 13/13 PASS**
  - `evaluateWebDigSalvageYield`: `0.278 us/call` (budget `50 us`)
  - `digAtView + fillPaddedChunk sync`: `0.127 ms`
- `node tools/check/src/cli.ts`: **17/17 PASS**

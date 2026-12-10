# 2026-12-10 — `packages/sim/src/agent-api`: Option B glass-bay walkability & stuck probing, overflow-safe `ts0` wrap & nullish/contact hardening

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-agent-api-optionb-overflow-hygiene-polish`
- **Scope:** `packages/sim/src/agent-api/{option-b.ts,observe.ts,grid.ts,autopilot.ts,public.ts,agent-api.test.ts}`

## What changed
1. **Pure Option B skylight exclusion & overflow-safe arc wrapping (`option-b.ts`, `public.ts`):**
   - Added pure `@arcward/core`-only leaf `option-b.ts` exporting `resolveAgentOptionBBandPairs` (explicit even/odd `bands >= 2` clamped `[1, 12]` and defaulted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `'oneill-banded-v1'` -> `3` pairs; open rings & Option A `bands < 2` -> `0`), `wrapAgentAbsS`, `wrapAgentDeltaS` (fast-path `deltaPosS` on canonical coordinates, modular `TILE_BASE_M` fallback on extreme `ts0 = 1e308`), and `isAgentPosOnOptionBWindow`.
2. **Option B glass-bay detection in local walkability grid & forward stuck probe (`grid.ts`, `observe.ts`):**
   - Updated `sampleLocalGrid` to classify Option B glass skylight cells as boundary (`surface: 'B'`, `walkable: '0'`) without sampling phantom terrain/water underneath glass bays.
   - Updated `probeForwardStuckHint` to treat Option B glass skylight strips ahead as blocked (`outOfRim || onOptionBWindow`), enabling walking agents to sidestep or switch to flycycle instead of marching onto glass bays.
3. **Overflow-safe distance math, contact hygiene & nullish guards (`observe.ts`, `grid.ts`, `autopilot.ts`):**
   - Replaced raw `deltaPosS` and `safeAbsS` across `observeSurroundings`, `scoutCandidates`, `sampleLocalGrid`, `createAutopilotState`, and `stepAutopilot` with `wrapAgentDeltaS` and `wrapAgentAbsS`.
   - Guarded `observeSurroundings` and `sampleLocalGrid` against non-string `id`/`kind`/`caption` and non-finite `count` in `presenceClusters`/`acousticCues` (preventing `localeCompare` `TypeError` during radar sort).
   - Guarded nullish `opts`, `config`, `ring`, and non-finite `originPos`/`yawRad` across `observeSurroundings`, `scoutCandidates`, `probeForwardStuckHint`, `sampleLocalGrid`, `createAutopilotState`, and `runAutopilotSimulation`, plus isolated `collectThermalColumns` in `scoutCandidates`.
4. **Regression tests (`agent-api.test.ts`):**
   - Added tests covering explicit/defaulted Option B `oneill-banded-v1` glass-bay walkability (`surface: 'B'`, `walkable: '0'`) and forward stuck probing, Option A preservation, overflow-safe `ts0 = 1e308` wrapping, malformed contact filtering, and nullish options/config safety.

## Verification & measurements
- `./node_modules/.bin/biome check packages/sim/src/agent-api/`: **7 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/agent-api/`: **1/1 file, 9/9 PASS** (`sampleLocalGrid 17x17 worldgen = 1.166 ms/call` vs `5 ms` budget)
- `./node_modules/.bin/vitest run --root apps/web --project node src/agent-explorer/ src/webmcp/`: **2/2 files, 24/24 PASS**
- `node tools/check/src/cli.ts`: **17/17 PASS**

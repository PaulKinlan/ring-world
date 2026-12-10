# 2026-12-10 — Sim Fauna Option B Defaulted 3L+3W Glass-Bay Exclusion, Sterile Vacuum/Wrecked Honesty & Safe Light Sampling

- **Tool / Model:** Antigravity (`m2-craft`, `[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sim-fauna-optionb-vacuum-hygiene-polish`
- **Related issues:** Refs #2219
- **Owned files (`5` files, strictly `packages/sim/src/fauna/**` + this new log):**
  - `packages/sim/src/fauna/option-b.ts` (new pure leaf)
  - `packages/sim/src/fauna/state.ts`
  - `packages/sim/src/fauna/public.ts`
  - `packages/sim/src/fauna/interactive.test.ts`
  - `docs/log/2026-12-10-feat-sim-fauna-optionb-vacuum-hygiene-polish.md`

## What changed

1. **Pure leaf Option B `3L+3W` & sterile habitat helpers (`option-b.ts`, `public.ts`):**
   - Added `resolveFaunaOptionBBandPairs` resolving `ends === 'caps'` + even `bands: 6`, odd `bands: 3`, or defaulted `generator === 'oneill-banded-v1'` (omitted/non-finite `bands`) to `3` pairs (capped at `12`, returning `0` on explicit Option A `bands < 2` and open rings).
   - Added `isFaunaRingSterile` (flagging airless vacuum rings `atmosphere.density < 0.08` and `'wrecked'` hulks).
   - Added `isFaunaWindowStripS` and overflow-safe multi-tile `isFaunaPosInOptionBWindow` (pre-wrapping `pos.ts0` modulo `circumferenceM / TILE_BASE_M`).
2. **Defaulted Option B glass exclusion across spawn, materialization, beckon & seasonal steering + vacuum/wrecked biological sterility (`state.ts`):**
   - `reloadLocalHerds` suppresses biological wildlife (`sp.bodyPlan !== 'construct'`) on airless vacuum rings and wrecked hulks while keeping autonomous Builder `'construct'` patrol drones intact, and excludes non-glider herds from defaulted Option B glass bays.
   - `materializeAndCull` clamps radial creature spread back to the safe Land Strip anchor whenever a non-glider creature's offset would land inside an Option B glass window strip.
   - `triggerFaunaCall(..., 'beckon')` and `steerResidentHerdsSeasonalAndBeckon` use the shared `option-b.ts` helpers so defaulted `oneill-banded-v1` cylinders never lure or drift ground/water fauna onto glass.
   - `stepFauna` clamps `pos.u` to `[-halfW, halfW]` and wraps `lightAtInto` inside `try/catch`.
3. **Zero WASM churn:** `packages/sim/src/fauna/steering.ts` and `packages/sim/src/fauna/wasm/` stay untouched (`0-ULP` bit-exact TS/WASM parity preserved).

## Verification & measurements

- `./node_modules/.bin/biome check packages/sim/src/fauna/`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/fauna/`: **3/3 files, 19/19 tests PASS** (`1.14 s`):
  - `src/fauna/wasm/wasm.test.ts`: **3/3 PASS** — `stepCreatures(192): wasm=0.0850 ms/tick vs ts=0.1049 ms/tick (1.23x, factor=1.00)` (budget `0.40 ms/tick`)
  - `src/fauna/fauna.test.ts`: **12/12 PASS** — `creatures=118 tick=0.2358 ms (norm 0.2358 ms, factor=1.00)` (budget `0.40 ms/tick`)
  - `src/fauna/interactive.test.ts`: **4/4 PASS**

# 2026-12-10 — Sim Ecology Option B Defaulted 3L+3W Glass-Bay & Vacuum/Wrecked Zero-Biomass Honesty

- **Tool / Model:** Antigravity (`m2-craft`, `[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sim-ecology-optionb-vacuum-hygiene-polish`
- **Related issues:** Refs #1222, #1484, #2219
- **Owned files (`5` files, strictly `packages/sim/src/ecology/**` + this new log):**
  - `packages/sim/src/ecology/option-b.ts` (new pure leaf)
  - `packages/sim/src/ecology/state.ts`
  - `packages/sim/src/ecology/public.ts`
  - `packages/sim/src/ecology/ecology.test.ts`
  - `docs/log/2026-12-10-feat-sim-ecology-optionb-vacuum-hygiene-polish.md`

## What changed

1. **Pure leaf Option B `3L+3W` & sterility helpers (`option-b.ts`, `public.ts`):**
   - Added `resolveEcologyOptionBBandPairs` (resolving `ends === 'caps'` + even `bands: 6`, odd `bands: 3`, or defaulted `generator === 'oneill-banded-v1'` with omitted/non-finite `bands` to `3` pairs, while preserving explicit Option A `bands < 2 -> 0` and open rings `0`).
   - Added `isEcologyRingSterile` (returning `true` on airless vacuum rings `atmosphere.density < 0.08` and `'wrecked'` hulks).
   - Added zero-alloc `isEcologyNormSInOptionBWindow(ring, sNorm, margin = 0.04)` and overflow-safe multi-tile `isEcologyPosInOptionBWindow(ring, pos, margin = 0.04)` (pre-wrapping `pos.ts0` modulo `circumferenceM / TILE_BASE_M`).
2. **Zero-biomass Option B glass-bay, vacuum & wrecked-hulk honesty in scalar & batch sampling (`state.ts`):**
   - `populateLocalSample` enforces exact `0` surface biomass (`densities = 0`, `totalProducer = 0`, `totalConsumer = 0`, `totalBiomass = 0`, `damage = 0`, `dominantSpeciesId = null`, `dominantRole = null`, `dominantDensity = 0`) on sterile rings and O'Neill Option B transparent glass bays (preventing bilinear Land-Strip bleed across glass seams), and zeroes any trailing stale slots in `out.densities` beyond `speciesCount` across ring switches.
   - `sampleLocalEcologyBatch` preserves `sampleAndSummarizeBatch` WAT/WASM kernel bit-exactness (`0-ULP`, zero `.wat`/`.wasm` churn) and zeroes sterile or Option B glass-bay probes (`totalProducer = 0`, `totalConsumer = 0`, `dominantDensity = 0`, `damage = 0`, `dominantSlot = -1`, `densities = 0`) with negligible branch overhead on open rings.

## Verification & measurements

- `./node_modules/.bin/biome check packages/sim/src/ecology/`: **10 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/ecology/`: **2/2 files, 15/15 tests PASS**:
  - `src/ecology/wasm/wasm.test.ts`: **5/5 PASS** — `batch(256q): wasm=0.0700 ms vs ts=0.1277 ms (1.83x)` | `dispersal(1024 cols): wasm=0.1382 ms vs ts=0.1869 ms (1.35x)` | `sampleLocalEcologyBatch(512): batch=0.1459 ms vs scalar=0.2474 ms (1.70x)`
  - `src/ecology/ecology.test.ts`: **10/10 PASS** — `sliced tick (1024 cells, 8 cols/tick): 10.8 us/tick` (budget `0.25 ms/tick`)

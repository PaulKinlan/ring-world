# 2026-12-10 — Sim Soaring Defaulted Option B 3L+3W Target Safety, Vacuum Honesty, Overflow-Safe Wrapping & NaN Self-Healing

- **Tool / Model:** Antigravity (`m2-craft`, `[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sim-soaring-optionb-vacuum-hygiene-polish`
- **Related issues:** Refs #331, #2219
- **Owned files (`5` files, strictly `packages/sim/src/soaring/**` + this new log):**
  - `packages/sim/src/soaring/option-b.ts` (new pure leaf)
  - `packages/sim/src/soaring/computer.ts`
  - `packages/sim/src/soaring/public.ts`
  - `packages/sim/src/soaring/soaring.test.ts`
  - `docs/log/2026-12-10-feat-sim-soaring-optionb-vacuum-hygiene-polish.md`

## What changed

1. **Pure leaf Option B `3L+3W`, vacuum honesty & overflow-safe wrap helpers (`option-b.ts`, `public.ts`):**
   - Added `resolveSoaringOptionBBandPairs` resolving `ends === 'caps'` + even `bands: 6`, odd `bands: 3`, or defaulted `generator === 'oneill-banded-v1'` (omitted/non-finite `bands`) to `3` pairs (capped at `12`, returning `0` on explicit Option A `bands < 2` and open rings).
   - Added `isSoaringRingVacuum` (flagging airless vacuum rings `atmosphere.density < 0.08`).
   - Added overflow-safe `wrapSoaringAbsS`, zero-alloc `wrapSoaringPosInto` (pre-wrapping `pos.ts0` modulo `circumferenceM / TILE_BASE_M`), `isSoaringPosOnOptionBWindow`, and zero-alloc `snapSoaringTargetToLandStripInto` to relocate O'Neill Option B glass-bay landing targets onto the nearest safe Land Strip interior.
2. **Vacuum honesty, Option B target flagging, overflow-safe wrapping & `NaN` self-healing (`computer.ts`):**
   - `stepVariometer`: guards nullish `state`/`input`, self-heals poisoned `NaN`/`±Inf` state fields (`prevAirspeedMps`, `prevYawRad`, `teClimbMps`, `yawRateRadS`, `beepPhase`), and silences acoustic lift/sink cues & centering honestly on airless vacuum rings.
   - `computeGlideReach`: guards nullish `spec`/`query`, preserves `0-ULP` `Object.is` bit-exact parity with `soaring-kernel.wasm` on normal finite coordinates while falling back to overflow-safe `wrapSoaringPosInto` when `deltaPosS` overflows or inputs are non-finite, reports zero aerodynamic glide reach (`effectiveLD = 0`, `trackLD = 0`, `maxReachM = 0`) in vacuum, and exposes `targetOnOptionBWindow` on `GlideReachResult`.
   - `stepCrossCountrySession`: guards nullish `state`/`pos`, self-heals poisoned `NaN` distance/time accumulators, and wraps `curPosScratch` via `wrapSoaringPosInto` before `deltaPosS` so extreme `ts0` or `NaN` coordinates never poison cross-country distance tracking.
3. **Zero WASM churn:** `packages/sim/src/soaring/wasm/` stays untouched (`0-ULP` `Object.is` parity preserved).

## Verification & measurements

- `./node_modules/.bin/biome check packages/sim/src/soaring/`: **8 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/soaring/`: **2/2 files, 9/9 tests PASS** (`469 ms`):
  - `src/soaring/wasm.test.ts`: **4/4 PASS** — `glideReachBatch(1024x20): wasm=0.168ms ts=0.878ms (5.24x)` | `varioSeq(512x40): wasm=0.202ms ts=0.343ms (1.70x)` (`0-ULP` `Object.is` parity)
  - `src/soaring/soaring.test.ts`: **5/5 PASS** — `combined eval: 0.1865 us/eval` (real budget `5 us/eval`)

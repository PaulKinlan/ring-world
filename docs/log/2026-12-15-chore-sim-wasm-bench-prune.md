# 2026-12-15 — Fix `building-128` bench target & prune dead `player/wasm` wrappers (`#6593`)

- **Issue:** `#6593` (`Refs #5374`, `Refs #5376`, `found,perf,size-S`)
- **PR:** `#6594`
- **Role:** `[antigravity m4-bundle]`
- **Branch:** `antigravity/chore-sim-wasm-bench-prune` (base `origin/main@c4c9e8b53`)

## Why (Design 70)

1. **`building-128` benchmark bug:** `packages/sim/src/movement-and-world.bench.ts` toggled `setForceBuildingTsFallback(true/false)` around pure-TS `evaluateShelterEnclosureInto` instead of WASM-backed `evaluateEnclosedShelterInto` (`packages/sim/src/building/log.ts`), hiding `building-kernel.wasm`'s `~10×` speedup behind a misleading `0.96× TIE_OVERLAP` row.
2. **Dead `0`-caller `player/wasm` wrappers & WAT exports:** `packages/sim/src/player/wasm.ts` carried 4 exported wrappers (`evalHemisphereBatch`, `evalWalkableNormalsBatch`, `stepFlatCapsuleBatch`, `evalRimClearanceSample`) and 6 typed-array views (`clrOut`, `rimZ`, `ptDx`, `ptDy`, `ptZ`, `normOut`) with `0` production callers across `packages/` and `apps/`. Three corresponding exports in `capsule-kernel.wat` (`considerHemisphereBatch`, `evalWalkableNormalsBatch`, `evalRimClearance`, plus helper `$consider_hemi` and constant `$SQRT1_2`) were dead outside tests/benches, and `hemisphere-64` was the sole `TS_WINS` (`0.67×`) row in `@arcward/sim`. Meanwhile `packages/sim/src/player/capsule.ts` uses `getCapsuleWasmRuntime()` directly for `stepCapsuleFlatBatch`, `beginCapsuleStep`, and `resolveSlideHit`.

## Changes

- **`packages/sim/src/player/wasm/capsule-kernel.wat`** (`624 -> 482` LOC, `-142` LOC): removed the 3 unused exports (`evalWalkableNormalsBatch`, `evalRimClearance`, `considerHemisphereBatch`), their dead helper `$consider_hemi`, and unused global `$SQRT1_2`. Kept `mem`, `isWalkableNormal`, `stepCapsuleFlatBatch`, `beginCapsuleStep`, and `resolveSlideHit` bit-exact with identical memory offsets (`ST_F64` at `0`, `ST_I32` at `104`, `SLIDE_F64` at `256`).
- **`packages/sim/src/player/wasm/capsule-kernel.wasm`** & **`bytes.ts`**: rebuilt via `node packages/sim/src/player/wasm/build.ts` and verified via `--check`:
  - `capsule-kernel.wasm`: **`3,736 B -> 2,928 B`** (**`-808 B` / `-21.6%`**, well below `4,096 B` sync limit, `0` imports, `1` static page).
  - `bytes.ts`: **`5,289 B -> 4,209 B`** (**`-1,080 B` / `-20.4%`**).
- **`packages/sim/src/player/wasm.ts`** (`585 -> 98` LOC, `-487` LOC): removed the 4 dead `0`-caller wrappers, `CAPSULE_WASM_MAX_BATCH`, `CapsuleFlatBatchState`, `RimClearanceResult`, and the 6 unused typed-array views (`clrOut`, `rimZ`, `ptDx`, `ptDy`, `ptZ`, `normOut`), keeping `CapsuleKernelExports`, `CapsuleWasmRuntime` (`stF64`, `stI32`, `slideF64`), `getCapsuleWasmRuntime`, `isCapsuleWasmActive`, and `setForceCapsuleTsFallback`.
- **`packages/sim/src/player/wasm.test.ts`** (`498 -> 392` LOC): asserts the exact 5 retained WASM exports (`beginCapsuleStep`, `isWalkableNormal`, `mem`, `resolveSlideHit`, `stepCapsuleFlatBatch`), preserves full `15,000`-tick `stepCapsuleFlatBatch` parity, all `stepCapsule` slope/cliff/lip/overhang/rebase parity checks, `isWalkableNormal` parity, `stepCapsuleFlatBatch` invalid-input/NaN guards, and the `10 × 1,000`-tick Rule-9 budget test via a local `runFlatBatchWasm` helper; removed tests for the 3 pruned dead wrappers.
- **`packages/sim/src/movement-and-world.bench.ts`**:
  - Fixed `building-128` to benchmark WASM-backed `evaluateEnclosedShelterInto` on `128` `BuildingPartRecord`s (mirroring `building/wasm/wasm.test.ts`).
  - Removed the dead `hemisphere-64` row.
  - Updated `capsule-60t` to compare `60×` pure-TS `stepCapsule` (with fixed `createFlatGround(GREAT_RING.circumferenceM, 20)`) vs direct `rt.exports.stepCapsuleFlatBatch(60, ...)` via a local helper.

## Measurements

### Binary & LOC deltas

| Artifact | Before | After | Delta |
| --- | ---: | ---: | ---: |
| `capsule-kernel.wasm` | `3,736 B` | `2,928 B` | **`-808 B` (`-21.6%`)** |
| `player/wasm/bytes.ts` | `5,289 B` | `4,209 B` | **`-1,080 B` (`-20.4%`)** |
| `player/wasm.ts` | `585` LOC | `98` LOC | **`-487` LOC** |
| `capsule-kernel.wat` | `624` LOC | `482` LOC | **`-142` LOC** |
| `player/wasm.test.ts` | `498` LOC | `392` LOC | `-106` LOC |
| Net code diff (6 files) | — | — | **`-688` net LOC** (`+230/-918`) |

### Logic bench (`pnpm --filter @arcward/tool-bench run bench:logic -- --filter sim`)

Baseline `c4c9e8b53` (`3/3` suites, `60` tasks, `22` pairs) vs after (`3/3` suites, `58` tasks, `21` pairs):

| Pair | Before (`pure-ts -> wasm`) | After (`pure-ts -> wasm`) | Verdict |
| --- | --- | --- | --- |
| `building-128` | `25.17 -> 26.21 us` (`0.96×`, `TIE_OVERLAP`) | **`141.88 -> 13.08 us` (`10.84×`)** | **`WASM_WINS`** |
| `capsule-60t` | `66.92 us -> 667.0 ns` (`100.33×`, `WASM_WINS`) | **`70.38 us -> 625.0 ns` (`112.60×`)** | **`WASM_WINS`** |
| `hemisphere-64` | `167.0 -> 250.0 ns` (`0.67×`, `TS_WINS`) | Removed (dead `0`-caller wrapper) | Pruned |

All `21/21` remaining pairs in `@arcward/sim` are `WASM_WINS` (`19`) or `TIE_OVERLAP` (`2`, both `> 1.3×`); `0` `TS_WINS`.

## Verification

- `packages/sim/package.json` defines `test:browser` (`src/core/worker.browser.test.ts`), so Stage 1 runs `pnpm check --strict --browser=none` (`0` Chromium) and Stage 2 waits for `[chromium-slot]` before running full `pnpm check --strict`.
- Exact-head check receipts are posted on PR `#6594`.

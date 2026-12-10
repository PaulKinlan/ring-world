# 2026-12-10 — `sim/autopilot`: Defaulted Option B `oneill-banded-v1` Bands, Overflow-Safe `ts0` Wrap with `0-ULP` WASM Parity & Input Hygiene

- **Agent / Model:** `m2-craft` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sim-autopilot-optionb-hygiene-polish`
- **Refs:** `#331`, `#2219`

## What changed

Strictly inside `packages/sim/src/autopilot/**` (zero edits to `packages/core`, `packages/sim/src/index.ts`, `.wat`/`.wasm` binaries, or other packages):

1. **Defaulted Option B `oneill-banded-v1` band-pair resolution & helpers ([`packages/sim/src/autopilot/autopilot.ts`](../../packages/sim/src/autopilot/autopilot.ts), [`packages/sim/src/autopilot/public.ts`](../../packages/sim/src/autopilot/public.ts)):**
   - Widened `FlightAutopilotSpec` to include optional `'generator'` and updated `resolveAutopilotBandPairs(spec)` to guard nullish `spec` and normalize omitted/`NaN` `bands` on `ends === 'caps'` + `generator === 'oneill-banded-v1'` to `3` pairs (`3L+3W`), while keeping explicit Option A (`bands < 2`) and open Ringworlds at `0`.
   - Exported `AUTOPILOT_OPTION_B_WINDOW_MARGIN = 0.04`, overflow-safe `wrapAutopilotAbsS`, and `isAutopilotPosOnOptionBWindow`.
2. **Overflow-safe `ts0` wrapping with `0-ULP` TS/WASM parity:**
   - Added zero-allocation `wrapPosIntoScratch` applied identically before BOTH `stepFlightAutopilotTs` and `packAutopilotSlot` (fast-pathing canonical `[0, C)` coordinates verbatim and overflow-safely wrapping large safe-integer `ts0` without touching `.wat`/`.wasm` binaries).
3. **Prototype-key, throwing-sampler & nullish-input hardening:**
   - Guarded `CRUISE_AGL_PRESETS_M` / `CRUISE_SPEED_PRESETS_MPS` lookups with `Object.hasOwn` via `resolveCruisePreset` so prototype keys (`'toString'`, `'constructor'`, `'__proto__'`) cleanly fall back to `'scenic'` instead of `NaN`.
   - Wrapped `sampleHeightM` calls in `try/catch` inside `sampleHeightAtAbs`.
   - Hardened `stepFlightAutopilot` and zero-alloc `stepFlightAutopilotBatch` (using module-level `batchValidIndices: Int32Array`) against nullish `state`/`input`/`spec`/`pos` and sparse `waypoints`/`target` entries.
4. **Regression tests ([`packages/sim/src/autopilot/autopilot.test.ts`](../../packages/sim/src/autopilot/autopilot.test.ts)):**
   - Added full coverage for defaulted/NaN Option B bands, huge safe-integer `ts0` with `Object.is` TS vs WASM parity, prototype `altitudePreset`, throwing `sampleHeightM`, nullish inputs, sparse waypoints, and mixed valid/nullish batch slots.

## Verification & measurements

- `./node_modules/.bin/biome check packages/sim/src/autopilot/`: **7 files, 0 issues**.
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**.
- `./node_modules/.bin/vitest run --root packages/sim --project node src/autopilot/`: **2/2 files, 11/11 PASS** (`0-ULP` WASM parity: `stepAutopilot = 0.580 us/step` vs `50 us` budget; `128-craft batch wasm = 44.74 us vs ts = 92.12 us`).
- `node tools/check/src/cli.ts`: **17/17 PASS**.

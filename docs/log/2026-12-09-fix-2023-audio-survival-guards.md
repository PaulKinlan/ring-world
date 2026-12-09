# 2026-12-09 — Harden `packages/audio/src/survival/` worklet lifecycle & DSP guards (`#2023`)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm worker `m2-audio`)
- **Issue:** `#2023`
- **Branch:** `antigravity/fix-2023-audio-survival-guards`

## What changed

1. **`packages/audio/src/survival/start.ts`**
   - Synced `currentParams` to the worklet node on `setActive(true)` and on lazy activation inside `triggerCue()` so `setParams()` updates performed while inactive are no longer silently dropped.
   - Wrapped `node.port.postMessage()` in `try/catch` (returning `boolean`) so closed/terminated ports never throw uncaught errors and `stats()` rejects immediately instead of hanging forever in `waiting`.
   - Coalesced pre-boot `pending` `params` messages via `pendingParamsIndex`.
   - Validated `isSurvivalCueKind(kind)` in `triggerCue()` before waking a dormant worklet and isolated throwing `opts.onCue` callbacks in `try/catch`.

2. **`packages/audio/src/survival/voice.ts`**
   - Guarded `CUE_CODE` lookups with `Object.hasOwn()` in `trigger()`.
   - Reset `#breathBp`, `#shelterLp`, and `#cueNoiseBp` SVF filter states on the hard unpressurized vacuum short-circuit.

3. **`packages/audio/src/survival/types.ts`**
   - Guarded `formatSurvivalCue()` via `isSurvivalCueKind(kind)` so prototype/unknown keys (`'toString'`) cannot leak native function strings into WCAG captions.

4. **`packages/audio/src/survival/survival.test.ts`**
   - Added regression tests covering prototype-key guards, dormant rejection of invalid cue kinds, pre-boot `params` coalescing, `setActive(false) -> setParams() -> setActive(true)` param sync, throwing `onCue` isolation, and closed-port `stats()` rejection.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/biome check packages/audio/src/survival`: PASS (`7` files, `0` issues)
- `./node_modules/.bin/tsc --noEmit -p packages/audio/tsconfig.json`: PASS
- Node Vitest (`packages/audio/src/survival/survival.test.ts`): **1/1 file, 5/5 tests PASS** (`659 ms`; `norm=0.0046 ms/block` vs `0.25 ms` budget)
- Chromium isolated (`packages/audio/src/survival/start.browser.test.ts`): **1/1 file, 1/1 test PASS** (`56 ms`)

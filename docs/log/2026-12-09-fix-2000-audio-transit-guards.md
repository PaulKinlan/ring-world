# 2026-12-09 — Harden `packages/audio/src/transit/` DSP & worklet lifecycle (`#2000`)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm worker `m2-audio`)
- **Issue:** `#2000`
- **Branch:** `antigravity/fix-2000-audio-transit-guards`

## What changed

1. **`packages/audio/src/transit/voice.ts`**
   - Guarded `KIND_CODE` and `STATION_PITCH_SCALE` lookups with `Object.hasOwn()` so unknown or prototype strings (`'toString'`, `'constructor'`) never set `#slotPitch = undefined` -> `NaN` or poison oscillator phases and delay lines.
   - Replaced int32-truncating `frames | 0` with `Number.isFinite(frames) ? Math.floor(frames) : 0`.
   - Downmixed `(outL + outR) * 0.5` whenever `mono || right === null` so hard-right panned chimes remain audible on 1-channel mono output.
   - Flushed output denormals (`flushDenormal`) and `#windFilter`/`#humFilter` SVFs at end of `render()`, and reset both SVFs on vacuum cutoff.

2. **`packages/audio/src/transit/start.ts`**
   - Wrapped `node.port.postMessage()` in `try/catch` (returning `boolean`) so closed/terminated ports never throw uncaught errors and `stats()` rejects immediately instead of hanging in `waiting`.
   - Coalesced pre-boot `pending` `params` messages via `pendingParamsIndex` and ensured `setActive(false)` mid-boot overwrites queued pre-boot params with `active: false` before `addModule()` resolves.
   - Switched `setActive`/`applySnapshot` gain transitions to smooth `applyOutputGain(true)` ramps (`setTargetAtTime` with `.value` fallback).
   - Validated `isTransitCueKind(kind)` and `isTransitStationAudioKind(stationKind)` and isolated throwing `opts.onCue` callbacks in `triggerCue()`.

3. **`packages/audio/src/transit/types.ts`**
   - Guarded `formatTransitCue()` with `isTransitCueKind`/`isTransitStationAudioKind` against unknown/prototype keys.

4. **`packages/audio/src/transit/transit.test.ts`**
   - Added regression tests covering prototype-key `NaN` prevention, `right === null` hard-right downmix, `0x8000_0000`/`NaN` `frames` clamping, `formatTransitCue` unknown keys, pre-boot `params` coalescing + mid-boot `setActive(false)`, throwing `onCue`, and closed-port `stats()` rejection.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/biome check packages/audio/src/transit`: PASS (`8` files, `0` issues)
- `./node_modules/.bin/tsc --noEmit -p packages/audio/tsconfig.json`: PASS
- Node Vitest (`packages/audio/src/transit/transit.test.ts`): **1/1 file, 6/6 tests PASS** (`194 ms`; 128-frame stereo render `raw=0.0575 ms`, `norm=0.0575 ms` vs `0.25 ms` budget)
- Chromium isolated (`packages/audio/src/transit/start.browser.test.ts`): **1/1 file, 1/1 test PASS** (`56 ms`)

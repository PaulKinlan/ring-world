# Log: Core `@arcward/audio` Unified Audio Director & AcousticCueBus Hardening

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/fix-audio-bus-director-cues-hardening`
- **Scope:** `packages/audio/src/bus/{director.ts,cues.ts,bus.test.ts}`, `docs/log/2026-12-10-fix-audio-bus-director-cues-hardening.md`

## What changed

1. **Click-free mid-ramp AudioParam transitions (`packages/audio/src/bus/director.ts`):**
   - Updated `setParamSmooth` to call `cancelAndHoldAtTime(now)` when available (with `try/catch` fallback to `cancelScheduledValues(now)`), clamp `now = Math.max(0, rawNow)`, and ignore non-finite values/time-constants so volume, mute, category-gain, and sidechain-duck changes mid-ramp no longer snap back to pre-automation values and click on WebKit/Chromium.
2. **Master limiter spec-range clamping, partial-init cleanup, bounded ducking & closed-context lifecycle (`packages/audio/src/bus/director.ts`):**
   - Clamped `DynamicsCompressorNode` overrides strictly to Web Audio spec ranges (`thresholdDb: [-100, 0]`, `kneeDb: [0, 40]`, `ratio: [1, 20]`, `attackS: [0, 1]`, `releaseS: [0, 1]`) so out-of-range options never throw `RangeError` and drop the master limiter to `null`.
   - Guarded nullish constructor `opts`, wrapped graph construction in `try/catch` disconnecting any partially-created nodes on mid-init failure before degrading cleanly to headless mode, capped active duckers at `MAX_ACTIVE_DUCKS = 64`, clamped sub-millisecond `holdMs` to `>= 1 ms` with stale-timer identity check (`this.#activeDucks.get(id) === entry`), made `getSharedAudioDirector` dispose & replace a director whose bound context closed externally, and attached `.catch(() => {})` on `resetSharedAudioDirector(true)` `close()` to prevent unhandled promise rejections.
3. **Compass bearing boundary `[0, 360)`, C1 control stripping, prototype-safe `RingPos` & listener snapshot dispatch (`packages/audio/src/bus/cues.ts`):**
   - Fixed `normalizeBearingDeg` returning `360` for inputs like `359.96` or `-0.04` (now normalizes cleanly to `0`, and strips `-0` on both bearing and `sanitizeDistM`).
   - Stripped C1 control characters (`0x7f..0x9f`) in addition to C0 controls from captions/IDs, guarded nullish `opts`/`query` and array inputs, required own finite properties (`Object.hasOwn`) in `cloneValidPos`, and iterated a snapshot of `#listeners` during `emit()` so re-entrant `subscribe()` calls never trigger in the same dispatch pass.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/bus/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/bus/bus.test.ts`): **1/1 file, 7/7 PASS** (`[audio-bus] 1000 AcousticCue emissions: 0.090 ms` vs `1 ms` real budget)

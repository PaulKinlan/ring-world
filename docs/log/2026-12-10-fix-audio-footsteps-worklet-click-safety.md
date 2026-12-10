# Log: Core `@arcward/audio` Footsteps Worklet, Click-Free `setVolume` & Cadence Hardening

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/fix-audio-footsteps-worklet-click-safety`
- **Scope:** `packages/audio/src/footsteps/{start.ts,worklet.ts,types.ts,footsteps.test.ts}`, `docs/log/2026-12-10-fix-audio-footsteps-worklet-click-safety.md`

## What changed

1. **Nullish port/opts crash fix & click-free `setVolume` (`packages/audio/src/footsteps/start.ts`):**
   - Guarded nullish/non-object `opts` in `startFootstepAudio` and guarded `const m = ev?.data; if (!m || typeof m !== 'object') return;` in `workletNode.port.onmessage` (preventing `TypeError` on nullish message events).
   - Clamped `t = Math.max(0, ctx.currentTime)` and invoked `cancelAndHoldAtTime(t)` (with `try/catch` fallback to `cancelScheduledValues(t)`) before `setTargetAtTime(safe, t, 0.03)` for click-free mid-ramp volume smoothing; isolated `obs.event` in `stop()`.
2. **Worklet processor options & outputs guards (`packages/audio/src/footsteps/worklet.ts`):**
   - Guarded non-object `processorOptions` and non-array `outputs` in `process()`.
3. **Cadence nullish & corrupted `nextFoot` guards (`packages/audio/src/footsteps/types.ts`):**
   - Guarded nullish `state`/`input` in `advanceFootstepCadence` and normalized `nextFoot` (`=== 1 ? 1 : -1`) so stride stereo pan is always finite `±FOOTSTEP_STRIDE_PAN`.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/footsteps/`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/footsteps/`): **2/2 files, 13/13 PASS** (`883 ms`; `128-frame 4-slot stereo 0.0131 ms` vs `< 0.10 ms` budget; WASM `10.68x`, parity `2.328e-10`)

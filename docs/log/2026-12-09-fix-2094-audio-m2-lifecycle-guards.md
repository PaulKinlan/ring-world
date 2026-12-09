# 2026-12-09 — Harden M2 `@arcward/audio` pre-boot flush, caption callbacks & cue clocks (`#2094`)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm worker `m2-audio`)
- **Issue:** `#2094`
- **Branch:** `antigravity/fix-2094-audio-m2-lifecycle-guards`

## What changed

1. **`packages/audio/src/weather/start.ts`**
   - Wrapped pre-boot `pending` `postMessage()` flush in `try/catch` (rejecting queued `stats` waiters cleanly on closed ports instead of skipping `workletNode.connect(output)` and leaking unsettled promises).
   - Isolated throwing `opts.onThunderArrive` callbacks inside `workletNode.port.onmessage` and wrapped the `output.gain.value = clamped` fallback in `try/catch`.

2. **`packages/audio/src/footsteps/start.ts`**
   - Wrapped pre-boot `pending` `postMessage()` flush in `try/catch` (rejecting queued `stats` waiters cleanly on closed ports).

3. **`packages/audio/src/stings/player.ts`**
   - Isolated throwing `opts.onCaption` callbacks inside `play()` so caption UI errors never abort sting playback.
   - Wrapped `resumable.resume()` and `closable.close()` in `Promise.resolve(...)` to handle non-thenable returns safely.

4. **`packages/audio/src/soundscape/cues.ts`**
   - Handled backward clock jumps (`safeNow < last`) and nullish `tracker`/`params` in `evaluateSoundscapeCues()`.

5. **Tests**
   - Added regression tests across `weather/weather.test.ts`, `footsteps/footsteps.test.ts`, `stings/stings.test.ts`, and `soundscape/cues.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/biome check packages/audio/src`: PASS
- `./node_modules/.bin/tsc --noEmit -p packages/audio/tsconfig.json`: PASS
- Node Vitest (`weather`, `footsteps`, `stings`, `soundscape/cues`): PASS

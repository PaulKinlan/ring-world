# 2026-12-09 — Harden `packages/audio/src/system-space/` voice, cues & player lifecycle (`#2062`)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm worker `m2-audio`)
- **Issue:** `#2062`
- **Branch:** `antigravity/fix-2062-audio-system-space-guards`

## What changed

1. **`packages/audio/src/system-space/voice.ts`**
   - Downmixed `0.5 * (outL + outR)` whenever `p.mono || right === null` and flushed denormals on final output samples so hard-right panned `gate-jump`/`rim-launch`/`dock-seal` events remain audible on 1-channel mono output.
   - Added `default: return EVENT_CODE_NONE` in `eventCode()` and an early return on `code === EVENT_CODE_NONE` in `triggerEvent()` so unknown/prototype event kinds never increment `totalEvents` or overwrite slot 0.

2. **`packages/audio/src/system-space/cues.ts`**
   - Exported `isSystemSpaceEventKind()` using `Object.hasOwn(EVENT_LABELS, kind)` and guarded `formatSystemSpaceEventCue()` so prototype strings (`'toString'`) cannot leak native function text into WCAG captions.
   - Handled backward clock jumps (`ts < last`) in `evaluateSystemSpaceCues()` so cooldown checks never stall after a clock rewind.

3. **`packages/audio/src/system-space/player.ts`**
   - Guarded non-finite `audioCtx.currentTime` and added `output.gain.value = masterVolume` fallback in `setVolume()` when `setTargetAtTime()` throws.
   - Validated `isSystemSpaceEventKind(kind)` in `triggerEvent()` before waking a dormant worklet or emitting captions, and isolated throwing `opts.onCue` callbacks in both `emitCues()` and `triggerEvent()`.

4. **`packages/audio/src/system-space/system-space.test.ts`**
   - Added regression tests covering `right === null` hard-right downmix, prototype event-kind guards, backward cue clock jump, throwing `onCue` isolation, and `setVolume()` fallback.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/biome check packages/audio/src/system-space`: PASS (`9` files, `0` issues)
- `./node_modules/.bin/tsc --noEmit -p packages/audio/tsconfig.json`: PASS
- Node Vitest (`packages/audio/src/system-space/system-space.test.ts`): **1/1 file, 8/8 tests PASS** (`192 ms`; `40.01 us/block` vs `500 us` budget)
- Chromium isolated (`packages/audio/src/system-space/start.browser.test.ts`): **1/1 file, 2/2 tests PASS** (`684 ms`)

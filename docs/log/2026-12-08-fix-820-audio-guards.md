# 2026-12-08 — Fix `@arcward/audio` guards, override sanitization, error teardown, and shared-seq read (#820)

Tool/model: `antigravity gemini-4-neon` (`@water-border`)

## What I did

Audited all files in `packages/audio/src/**` and `apps/web/src/flags/audio-ambience.ts` before authoring `docs/tasks/audio-soundscape.md` (`#178`). Filed `#820` (`found`, `bug`, `size-S`) for four concrete defects in `packages/audio/src/**` and fixed them:

1. **Non-finite `sampleRate` and invalid/oversized `n` guards (`packages/audio/src/ambience/voice.ts`, `packages/audio/src/worklet/wind-voice.ts`):**
   - Changed `AmbienceVoice` constructor to check `Number.isFinite(sampleRate) && sampleRate > 0` before accepting `sampleRate`, matching `WindVoice` and preventing `Infinity` from zeroing `#sampleSmooth` and SVF `tan(π * fc / ∞)`.
   - Guarded `render(...)` in both `AmbienceVoice` and `WindVoice` against non-finite / `<= 0` `n`, clamping the effective frame count to `Math.min(Math.floor(n), left.length, right ? right.length : left.length)` so `this.frames` and block slew cannot be corrupted by bad callers.
2. **Sanitized `fixedStrength` and `setWindOverride` (`packages/audio/src/start.ts`, `packages/audio/src/ambience/start.ts`, `packages/audio/src/ambience/worklet.ts`):**
   - Clamped finite `fixedStrength` to `[0, 1]` (falling back to `FIXED_STRENGTH` on non-finite input) in `startAudio`, `startAmbienceAudio`, and `AmbienceProcessor`.
   - Clamped finite `setWindOverride` values to `[0, 1]` (and treated `null` / non-finite as clearing the override) in both `startAmbienceAudio` and `AmbienceProcessor`, so negative values like `-0.5` clamp to `0` instead of silently disabling the override.
3. **Node, `MessagePort`, and `output` `GainNode` teardown on errors (`packages/audio/src/start.ts`, `packages/audio/src/ambience/start.ts`):**
   - Extracted an idempotent `teardown(sendStop)` helper used by `node.onprocessorerror`, `ready.catch`, and `stop()`.
   - When the worklet processor errors or `ready` rejects after `AudioWorkletNode` construction (e.g. `node.connect` throws), the underrun timer and pending queue are cleared, `node.port.onmessage` / `node.onprocessorerror` are nulled, `node.port.close()` and `node.disconnect()` are called, and `output.disconnect()` runs once. Subsequent `stop()` / `setVolume()` calls safely no-op without posting to a closed port.
4. **Safe `readAmbienceSeq` helper (`packages/audio/src/ambience/shared.ts`, `packages/audio/src/ambience/worklet.ts`):**
   - Exported `readAmbienceSeq(views)` using `SEQ_INDEX` and the `SharedArrayBuffer` check, replacing the raw `Atomics.load(this.#paramViews.i32, 0)` call in `AmbienceProcessor.process`.

## Checks & measurements

- `pnpm --filter @arcward/audio typecheck` — passed.
- `pnpm --filter @arcward/audio lint` — passed.
- `pnpm --filter @arcward/audio exec vitest run --project node` — `34/34` passed (`6` files, including new `packages/audio/src/start.test.ts`).
  - `AmbienceVoice.render` 128-frame stereo median: `0.00557 ms` (budget `0.15 ms` at 48 kHz).
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated` — `12/12` passed (`2` files, `0` underruns, `0` failed snapshot reads, including new `#820` `fixedStrength`/`setWindOverride` live AudioContext test).
- `node tools/check/src/cli.ts` — passed.

## Left unfinished

None for `#820`. Next step is authoring `docs/tasks/audio-soundscape.md` (`Refs #178`) on a separate branch.

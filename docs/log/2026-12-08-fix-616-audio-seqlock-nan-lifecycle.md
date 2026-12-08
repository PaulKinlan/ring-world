# 2026-12-08 — `fix-616-audio-seqlock-nan-lifecycle` (#616)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix` swarm worker)
- **Branch:** `antigravity/fix-616-audio-seqlock-nan-lifecycle`
- **Issue:** #616 (proactive bug, lifecycle & edge-case audit of `packages/audio/src/**` and `packages/testkit/src/**`; `packages/testkit/src/**` audited clean)

## Audit findings & fixes

1. **ARM64 weak-memory seqlock torn-read fixes (`wind-params.ts`, `ambience/shared.ts`):**
   - `packages/audio/src/wind-params.ts`: replaced closing `Atomics.load(v.i32, SEQ_INDEX)` in `readMotion` with `Atomics.or(v.i32, SEQ_INDEX, 0)` (seq-cst release-acquire RMW `ldsetal` on ARM64) so preceding plain `Float64Array` loads cannot reorder past the closing sequence check.
   - `packages/audio/src/ambience/shared.ts`: replaced `Atomics.store` odd/even transitions in `writeAmbienceParams` with `Atomics.add(i32, SEQ_INDEX, 1)` (seq-cst RMW ordering payload stores strictly between odd/even transitions on ARM64, plus bumping `-1 + 1 -> 0` to `2` so committed state never collides with virgin `seq === 0`), and replaced closing `Atomics.load` in `readAmbienceParams` with `Atomics.or(i32, SEQ_INDEX, 0)`.

2. **Web Audio `volume` sanitization, post-stop guards, and `onprocessorerror` interval leak fixes (`start.ts`, `ambience/start.ts`):**
   - `packages/audio/src/start.ts` & `packages/audio/src/ambience/start.ts`: sanitized initial `opts.volume` and `startAudio().setVolume(v)` into finite `[0, 2]` (preventing Web Audio `TypeError` on `NaN`/`Infinity` and inverted negative gain); added `stopped`/`failed` guards on `startAudio().setVolume` and `override` (sanitizing non-finite overrides); cleared `timer` (`clearInterval`) and `pending` inside `onprocessorerror` and `ready.catch`; and detached `node.port.onmessage` / `node.onprocessorerror` + closed `node.port` on `stop()`.

3. **Permanent `NaN` SVF filter state poisoning fixes (`worklet/wind-voice.ts`, `worklet/wind.ts`):**
   - `packages/audio/src/worklet/wind-voice.ts`: sanitized `sampleRate`, `initialStrength`, and `target` in `WindVoice` and flushed denormals in `ic1`/`ic2`.
   - `packages/audio/src/worklet/wind.ts`: sanitized `opts.fixedStrength` and `'override'` messages into finite `[0, 1]` before passing to `WindVoice`.

## Checks run

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/audio typecheck`: PASS.
- `pnpm --filter @arcward/audio lint`: PASS (`0` issues).
- `pnpm --filter @arcward/audio exec vitest run --project node`: PASS (incl. new `seqlock.test.ts` multi-threaded ARM64 `worker_threads` torn-read stress tests for both `readMotion` and `readAmbienceParams` with `torn === 0`).
- `TURBO_SCM_BASE=origin/main pnpm check`: PASS across `@arcward/audio` (Node + Chromium) and affected `@arcward/web`.

# 2026-12-08 — Make soundscape seqlock torn-read test scheduling-independent (`Closes #1038`)

Tool / model: `antigravity gemini-4-neon` (`testkit-fix` worker).

## What I did

Fixed the CI thread-scheduling flake in `packages/audio/src/soundscape/params.test.ts` (`"observes zero torn reads in readSoundscapeParams under concurrent SharedArrayBuffer writes"`):

1. **Deterministic writer-ready handshake:** Wait for `parentPort.postMessage('ready')` sent *after* the worker commits its first snapshot (instead of `worker.once('online')`, which fires before the script executes), plus an early-exit error listener.
2. **Eliminate fixed time-window cutoff & 2-core starvation:**
   - Removed the fixed `200 ms` / `5 s` wall-clock loop cutoff; the reader now loops deterministically until `reads >= 1_000` and `seenValues.size >= 2` (bounded only by Vitest's test timeout), proving both real cross-thread updates and zero torn reads (`torn === 0`).
   - Worker writes tight bursts of `128` concurrent updates (preserving real lock-free seqlock contention) and pauses briefly (`Atomics.wait(stop, 0, 0, 1)`) with `seq` even between bursts; reader yields via `setImmediate` after `16` consecutive contention misses so a busy 2-core runner never starves either thread.
   - Used single-atomic-release wrap (`prevEven === -2 ? 3 : 1`) in the writer and `Atomics.notify(stopFlag, 0)` on teardown for instantaneous worker shutdown.

## Checks run

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/audio run typecheck` & `lint` (`55` files, `0` issues): PASS
- `pnpm --filter @arcward/audio exec vitest run --project node src/soundscape/params.test.ts`: **3/3 consecutive runs PASS** (`6/6` tests each in `17 ms`, `18 ms`, `19 ms` — down from `~224 ms` fixed spin).

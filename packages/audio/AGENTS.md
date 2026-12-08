# @arcward/audio

AudioWorklet sound. M1: a wind skeleton.

- **Layer:** 5. May depend only on packages of a lower layer: `@arcward/core`, `@arcward/transport`, `@arcward/obs`.
- **Tasks:** `audio-skeleton` (see `docs/tasks/`, and the matching GitHub issue).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## How it works

`startAudio(ctx, view)` loads `src/worklet/wind.ts` (Vite `?worker&url`) and plays it
through a master gain. The worklet reads height and speed from the sim's view snapshot
in shared memory (`wind-params.ts`, allocation-free); with `view === null` it plays at a
fixed strength. The synth is `src/worklet/wind-voice.ts`. Underruns come from Chrome's
`AudioContext.playbackStats` and go to `obs` as `audio.underruns`.

Rule: nothing reachable from `process` allocates. Read the snapshot through `readMotion`,
not core's `readView` (that one takes a closure).

`pnpm soak` plays 5 minutes of wind on a real AudioContext and fails on any underrun;
`VITE_SOAK_S=10 pnpm soak` for a short run. `workbench/` has sliders for height and speed.

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Test in under 30 seconds

```
pnpm test audio
```

or, from this folder, `pnpm vitest run`.

## Budgets

See `@arcward/core` `budgets.ts` and plan sections 7 to 13. Record measurements in your
log file.

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.

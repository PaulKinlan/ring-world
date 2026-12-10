# 2026-12-10 — Audio Seqlock Views, Wind-Params & Caption Cue Safety (`packages/audio/src/{wind-params,soundscape/shared,soundscape/cues,ambience/shared,fauna/cues}.ts`)

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-audio-seqlock-cues-wind-params-hardening`
- **Scope (`10` files, `8 M` + `2 A`):**
  - `packages/audio/src/wind-params.ts` & `packages/audio/src/wind-params.test.ts`
  - `packages/audio/src/soundscape/shared.ts`, `packages/audio/src/soundscape/cues.ts`, `packages/audio/src/soundscape/cues.test.ts`
  - `packages/audio/src/ambience/shared.ts` & `packages/audio/src/ambience/params.test.ts`
  - `packages/audio/src/fauna/cues.ts` & `packages/audio/src/fauna/cues.test.ts` (new)
  - `docs/log/2026-12-10-feat-audio-seqlock-cues-wind-params-hardening.md` (new)

## Real Bugs Fixed & Hardening

1. **Seqlock bounds & `maxTries` stall protection (`wind-params.ts`, `soundscape/shared.ts`, `ambience/shared.ts`):**
   - Guarded minimum `i32` / `f64` / `f32` typed-array lengths before `Atomics.load`/`Atomics.add` so truncated views fail closed instead of throwing `RangeError`.
   - Capped `maxTries` at `1024` across `readMotion`, `readSoundscapeParams`, and `readAmbienceParams` so huge `maxTries` cannot stall the audio thread.
2. **Caption cue `NaN` & tracker self-healing (`fauna/cues.ts`, `soundscape/cues.ts`):**
   - Fixed real `NaN` bug in `fauna/cues.ts` `dawn-chorus` where `faunaDensity: NaN` poisoned `Math.max(p.birdActivity, p.faunaDensity)` and suppressed valid bird activity.
   - Self-healed corrupted non-finite `tracker.lastEmittedMs[kind]` in both `fauna/cues.ts` and `soundscape/cues.ts`, and guarded malformed tracker/array/output inputs cleanly.

## Verification

- `./node_modules/.bin/biome check` (`9` touched TS files): **9 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/audio --project node src/wind-params.test.ts src/seqlock.test.ts src/soundscape/cues.test.ts src/ambience/params.test.ts src/fauna/cues.test.ts`: **5/5 files, 29/29 PASS (`681 ms`)**

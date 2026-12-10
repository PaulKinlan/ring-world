# 2026-12-10 — Harden `habitat-acoustics`, `traversal-audio`, and `storm-audio` Worklet Hosts & Zero-Alloc Processors

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-audio-habitat-traversal-storm-worklet-safety`
- **Owns:** `packages/audio/src/{habitat-acoustics,traversal-audio,storm-audio}/{start.ts,worklet.ts,*.test.ts}`

## Real Bugs Fixed & Hardening

1. **Forever-hanging `stats()` promises & un-unref'd timers (`traversal-audio/start.ts`, `storm-audio/start.ts`, `habitat-acoustics/start.ts`):**
   - Added a `500 ms` fallback timeout with `.unref?.()` (and `clearTimeout` on reply, `stop()`, or `onprocessorerror`) in `traversal-audio/start.ts` and `storm-audio/start.ts`, where previously an unanswered `stats()` promise leaked forever.
   - Added `.unref?.()` to `habitat-acoustics/start.ts`'s `stats()` timeout.
2. **Audio-thread heap allocation in `process()` (`traversal-audio/worklet.ts`, `storm-audio/worklet.ts`):**
   - Replaced dynamic `this.#monoScratch = new Float32Array(ch0.length)` allocation and per-block `ch0.subarray(...)` multi-channel copy with fixed pre-allocated `MONO_SCRATCH_FRAMES = 128` (`#monoScratchL`, `#monoScratchR`) chunked processing and safe `Math.min(frames, extra.length)` loops.
   - Hardened all three `worklet.ts` files against non-object/array `processorOptions`, invalid `sampleRate < 8_000`, missing `this.port`, malformed `outputs`/`out`, length-mismatched stereo channels, and duplicate `registerProcessor`.
3. **Host lifecycle, URL cache & input safety (`{habitat-acoustics,traversal-audio,storm-audio}/start.ts`):**
   - Guarded nullish/array `opts` (widening signature to `| null = {}`).
   - Upgraded `addModule` caching from `WeakMap<BaseAudioContext, Promise<void>>` to `WeakMap<BaseAudioContext, Map<string, Promise<void>>>` wrapped in `Promise.resolve().then(...)` so distinct `workletUrl`s load independently and synchronous throws reject cleanly.
   - Short-circuited `ctx.state === 'closed'` before and after `addModule()`.
   - Wired `created.onprocessorerror` (isolated `obs.error` + pending `stats()` flush + full port/node teardown) and cleared `port.onmessage`, `onprocessorerror`, and `port.close?.()` on `connect()` failure and `stop()`.
   - Sanitized non-finite `distanceM`/`azimuthRad`/`intensity` in `storm-audio` `triggerThunder()` before posting to the worklet.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/habitat-acoustics/ packages/audio/src/traversal-audio/ packages/audio/src/storm-audio/`: 0 issues
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/audio` Node Vitest (`src/habitat-acoustics/ src/traversal-audio/ src/storm-audio/`): all tests + WASM parity PASS

# 2026-12-10 — Harden `volcanic-geothermal`, `alpine-glacier`, `desert-canyon`, and `shelter-hearth` Worklet Hosts & Zero-Alloc Processors

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-audio-volcanic-glacier-desert-shelter-worklet-safety`
- **Owns:** `packages/audio/src/{volcanic-geothermal,alpine-glacier,desert-canyon,shelter-hearth}/{start.ts,worklet.ts,*.test.ts}`

## Real Bugs Fixed & Hardening

1. **Forever-hanging `stats()` promises fixed across all 4 hosts (`start.ts`):**
   - Added `500 ms` `STATS_TIMEOUT_MS` fallback timeout with `.unref?.()` and `clearTimeout` on reply, `stop()`, or `onprocessorerror`.
2. **Audio-thread heap allocation & unsafe multi-channel copy bugs fixed across all 4 processors (`worklet.ts`):**
   - Replaced dynamic `this.#monoScratch = new Float32Array(ch0.length)` + `.subarray()` + unchecked `out[c]?.set(ch0)` inside `process()` with pre-allocated `MONO_SCRATCH_FRAMES = 128` (`#monoScratchL`, `#monoScratchR`) chunking and length-clamped extra-channel copy loops (verified `f32Allocs === 0` across 128 & 256 frames).
   - Added `sampleRate >= 8_000` guard, non-object/array `processorOptions` guard, `if (this.port)` guard, `Array.isArray(outputs)` / `Array.isArray(out)` guard, `this.#engine.reset()` on `'stop'`, finite impulse-arg validation (`calving`, `crackle`, `ember`), and `try/catch` around `registerProcessor`.
3. **Host lifecycle, URL cache & impulse input safety across all 4 hosts (`start.ts`):**
   - Guarded nullish/array `opts` (`| null = {}`), upgraded `addModule` caching to per-URL `WeakMap<BaseAudioContext, Map<string, Promise<void>>>` wrapped in `Promise.resolve().then(...)`, short-circuited `ctx.state === 'closed'` before/after `addModule()`, wired `created.onprocessorerror` (isolated `obs.error` + pending `stats()` flush + unified `teardownNode()`), and sanitized non-finite `triggerCalving` / `triggerCrackle` / `triggerEmberPop` args before posting.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/volcanic-geothermal/ packages/audio/src/alpine-glacier/ packages/audio/src/desert-canyon/ packages/audio/src/shelter-hearth/`: 0 issues
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/audio` Node Vitest (`src/volcanic-geothermal/ src/alpine-glacier/ src/desert-canyon/ src/shelter-hearth/`): all tests + WASM parity PASS

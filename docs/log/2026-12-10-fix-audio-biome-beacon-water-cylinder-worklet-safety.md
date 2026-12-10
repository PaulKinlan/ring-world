# 2026-12-10 — Harden `biome-ambience`, `beacon-chimes`, `water-acoustics`, and `cylinder-resonance` Worklet Hosts & Zero-Alloc Processors

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-audio-biome-beacon-water-cylinder-worklet-safety`
- **Owns:** `packages/audio/src/{biome-ambience,beacon-chimes,water-acoustics,cylinder-resonance}/{start.ts,worklet.ts,*.test.ts}`

## Real Bugs Fixed & Hardening

1. **Forever-hanging `stats()` promises fixed across all 4 hosts (`start.ts`):**
   - Added `500 ms` fallback timeout (`STATS_TIMEOUT_MS`) with `.unref?.()` and `clearTimeout` on reply, `stop()`, or `onprocessorerror`.
2. **Audio-thread heap allocation & unguarded `registerProcessor` bugs fixed across all 4 processors (`worklet.ts`):**
   - Replaced dynamic `this.#monoScratch = new Float32Array(outL.length)` and per-block `subarray` / unchecked `extra.set(outL)` calls inside `process()` with pre-allocated `MONO_SCRATCH_FRAMES = 128` (`#monoScratchL`, `#monoScratchR`) chunking and length-checked extra-channel copy loops (verified `f32Allocs === 0` across 128 & 256 frames).
   - Wrapped top-level `registerProcessor(...)` in `typeof registerProcessor === 'function'` + `try/catch` (fixing unguarded top-level throws in `beacon-chimes`, `water-acoustics`, and `cylinder-resonance`), added `this.#engine.reset()` on `'stop'`, and guarded `processorOptions`, `sampleRate >= 8_000`, `this.port`, `outputs`/`out`, and stereo channel lengths.
3. **Host lifecycle & per-URL module cache hardening across all 4 hosts (`start.ts`):**
   - Guarded nullish/array `opts` (`| null = {}`), upgraded `addModule` caching to per-URL `WeakMap<BaseAudioContext, Map<string, Promise<void>>>` wrapped in `Promise.resolve().then(...)`, short-circuited `ctx.state === 'closed'` before/after `addModule()`, wired `created.onprocessorerror` (isolated `obs.error` + pending `stats()` flush + full teardown), and unified `teardownNode()` (`onprocessorerror = null`, `port.onmessage = null`, `{ type: 'stop' }`, `port.close?.()`, `disconnect()`).

## Verification

- `./node_modules/.bin/biome check packages/audio/src/biome-ambience/ packages/audio/src/beacon-chimes/ packages/audio/src/water-acoustics/ packages/audio/src/cylinder-resonance/`: 0 issues
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/audio` Node Vitest (`src/biome-ambience/ src/beacon-chimes/ src/water-acoustics/ src/cylinder-resonance/`): all tests + WASM parity PASS

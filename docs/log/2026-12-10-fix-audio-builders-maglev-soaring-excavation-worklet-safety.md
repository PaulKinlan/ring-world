# 2026-12-10 — Harden `builders-gate`, `maglev-transit`, `soaring-wind`, and `excavation-bed` Worklet Hosts & Zero-Alloc Processors

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-audio-builders-maglev-soaring-excavation-worklet-safety`
- **Owns:** `packages/audio/src/{builders-gate,maglev-transit,soaring-wind,excavation-bed}/{start.ts,worklet.ts,*.test.ts}`

## Real Bugs Fixed & Hardening

1. **Forever-hanging `stats()` promises & unguarded host calls (`start.ts` across all 4 modules):**
   - Added `500 ms` `STATS_TIMEOUT_MS` fallback timeout with `.unref?.()` and `clearTimeout` on reply, `stop()`, or `onprocessorerror`.
   - Fixed bare `new AudioWorkletNode(...)`, unguarded `obs.error(...)`, post-`stop()` `setSample()` state mutation, and unguarded `active.port.onmessage = null` in `soaring-wind/start.ts` & `excavation-bed/start.ts`.
   - Guarded nullish/array `opts` (`| null = {}`), upgraded `addModule` caching to per-URL `WeakMap<BaseAudioContext, Map<string, Promise<void>>>` wrapped in `Promise.resolve().then(...)`, short-circuited `ctx.state === 'closed'` before/after `addModule()`, wired `created.onprocessorerror` (isolated `obs.error` + pending `stats()` flush + unified `teardownNode()`), and clamped non-finite impulse args (`triggerHarmonicSurge`, `triggerStationDetent`, `triggerThermalGust`, `triggerFractureBurst`, `triggerGlassGuardPing`).
2. **Audio-thread heap allocation & unsafe multi-channel copy bugs fixed across all 4 processors (`worklet.ts`):**
   - Eliminated dynamic `new Float32Array(ch0.length)` + `.subarray()` + unchecked `out[c]?.set(ch0)` inside `process()`, replacing with pre-allocated `MONO_SCRATCH_FRAMES = 128` (`#monoScratchL`, `#monoScratchR`) chunking and length-clamped extra-channel copy loops (verified `f32Allocs === 0` across 128 & 256 frames).
   - Added `sampleRate >= 8_000`, non-object/array `processorOptions`, `if (this.port)`, `Array.isArray(outputs)` / `Array.isArray(out)`, `this.#engine.reset()` on `'stop'`, finite impulse-arg validation, and `try/catch` around `registerProcessor`.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/builders-gate/ packages/audio/src/maglev-transit/ packages/audio/src/soaring-wind/ packages/audio/src/excavation-bed/`: 0 issues
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/audio` Node Vitest (`src/builders-gate/ src/maglev-transit/ src/soaring-wind/ src/excavation-bed/`): all tests + WASM parity PASS

# 2026-12-10 — `@arcward/audio` `cave-drip`, `aurora-choir` & `tidal-estuary` Worklet Host & Zero-Alloc Processor Hardening

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-audio-cave-aurora-tidal-worklet-safety`
- **Scope (`10` files, `9 M` + `1 A`):**
  - `packages/audio/src/cave-drip/{start.ts,worklet.ts,cave-drip.test.ts}`
  - `packages/audio/src/aurora-choir/{start.ts,worklet.ts,aurora-choir.test.ts}`
  - `packages/audio/src/tidal-estuary/{start.ts,worklet.ts,tidal-estuary.test.ts}`
  - `docs/log/2026-12-10-fix-audio-cave-aurora-tidal-worklet-safety.md`

## What changed

1. **Host lifecycle hardening (`{cave-drip,aurora-choir,tidal-estuary}/start.ts`):**
   - Upgraded `loadedModules` from `WeakMap<BaseAudioContext, Promise<void>>` to per-URL `WeakMap<BaseAudioContext, Map<string, Promise<void>>>` wrapped in `Promise.resolve().then(() => ctx.audioWorklet.addModule(href))` so distinct URLs do not collide and synchronous throws evict the failed entry.
   - Guarded nullish/array `options` (`Start*Options | null = {}`), closed `AudioContext` (`ctx.state === 'closed'`) before and after `addModule()`, and post-`stop()` `setSample()` mutations.
   - Added a `500 ms` `STATS_TIMEOUT_MS` timeout with `.unref?.()` and `clearTimeout` on reply / `stop()` / `onprocessorerror` / failed `postMessage()` so `stats()` never hangs forever.
   - Wired `created.onprocessorerror` in `cave-drip/start.ts` (previously missing) and wrapped all `obs.error(...)` telemetry calls in `try/catch` (`safeObsError`) across all three modules.
   - Unified `teardownNode()` (`onprocessorerror = null`, `port.onmessage = null`, `{ type: 'stop' }`, `port.close?.()`, `disconnect()`), and finite-clamped all impulse trigger arguments (`triggerCaveDrip`, `triggerRockfallRumble`, `triggerCoronaGlint`, `triggerEclipseChime`, `triggerMudBubble`, `triggerMarshCall`).

2. **Processor safety & mono audio-loss fix (`{cave-drip,aurora-choir,tidal-estuary}/worklet.ts`):**
   - Fixed a real mono-bus audio-loss bug in `aurora-choir/worklet.ts` where `outR = out[1] ?? outL` aliased both channels onto `outL` (overwriting left-channel energy with right); replaced with pre-allocated `MONO_SCRATCH_FRAMES = 128` (`#monoScratchL`/`#monoScratchR`) chunked `0.5 * (L + R)` downmix with zero allocations on standard 128/256-frame blocks.
   - Replaced unsafe `extra.set(outL)` (`RangeError` when extra channel is shorter than `outL`) with length-clamped copy loops across all three processors.
   - Guarded `sampleRate >= 8_000`, non-object/array `processorOptions`, `if (this.port)`, non-object/array messages, finite impulse numbers, `Array.isArray(outputs)` / `Array.isArray(out)` / `instanceof Float32Array`, exported `CaveDripProcessor` with Node-safe `BaseProcessor`, and wrapped `registerProcessor(...)` in `try/catch`.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/cave-drip/ packages/audio/src/aurora-choir/ packages/audio/src/tidal-estuary/`
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/audio exec vitest run src/cave-drip/ src/aurora-choir/ src/tidal-estuary/`

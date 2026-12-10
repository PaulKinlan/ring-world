# 2026-12-10 — Core `@arcward/audio` Infrastructure Hardening (`start.ts`, `worklet/wind.ts`, `bus/{director,cues}.ts`)

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-audio-core-bus-wind-infra-safety`
- **Scope (`7` files, `6 M` + `1 A`):**
  - `packages/audio/src/start.ts`
  - `packages/audio/src/start.test.ts`
  - `packages/audio/src/worklet/wind.ts`
  - `packages/audio/src/bus/director.ts`
  - `packages/audio/src/bus/cues.ts`
  - `packages/audio/src/bus/bus.test.ts`
  - `docs/log/2026-12-10-fix-audio-core-bus-wind-infra-safety.md`

## What changed

1. **Core wind host (`start.ts`):**
   - Guarded `isContextClosed(ctx)` (`ctx.state === 'closed'`) before and after `addModule()` and post-constructor, array `opts`, missing `ctx.audioWorklet.addModule`, and missing `globalThis.AudioWorkletNode`.
   - Added `500 ms` `STATS_TIMEOUT_MS` on `stats()` with DOM-safe `(timer as unknown as { unref?: () => void }).unref?.()` and `clearTimeout` on reply / `rejectWaiting` / failed `postMessage()`, plus `.unref?.()` on `pollUnderruns` `setInterval`.
   - Isolated all `obs.error`, `obs.event`, and `obs.count` calls in `try/catch` (`safeObs*`) so telemetry errors during `onprocessorerror` never leave pending `stats()` promises hanging.
2. **Core wind worklet processor (`worklet/wind.ts`):**
   - Replaced unsafe `(out[c] as Float32Array).set(left)` (`RangeError` when extra channels are shorter than `left`) with length-clamped copy loops; guarded `out[1].length >= left.length` before stereo dispatch.
   - Guarded `sampleRate >= 8_000`, non-object/array `processorOptions`/messages, `if (this.port)`, `Array.isArray(outputs)` / `Array.isArray(out)` / `instanceof Float32Array`, exported Node-safe `WindProcessor`, and wrapped `registerProcessor(...)` in `try/catch`.
3. **Unified audio director & spatial cue bus (`bus/{director,cues}.ts`):**
   - Rejected array inputs in `AudioDirector` constructor, `duck()`, `AcousticCueBus` constructor, and `activeCues()`.
   - Added `.unref?.()` to `AudioDirector.duck()` hold timers so short duck timers never keep Node processes alive.
   - Enforced `Object.hasOwn` across all `AcousticCueInput` fields in `AcousticCueBus.emit()` so prototype-inherited cue fields cannot spoof captions, bearings, distances, or IDs.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/start.ts packages/audio/src/start.test.ts packages/audio/src/worklet/wind.ts packages/audio/src/bus/`
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`
- `node tools/check/src/cli.ts`
- `./node_modules/.bin/vitest run --root packages/audio src/start.test.ts src/bus/bus.test.ts src/worklet/ src/wind-params.test.ts src/lifecycle.test.ts`

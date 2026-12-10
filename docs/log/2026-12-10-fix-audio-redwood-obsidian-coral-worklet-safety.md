# 2026-12-10 — `@arcward/audio` `redwood-canopy`, `obsidian-steppe` & `coral-lagoon` Worklet Host & Zero-Alloc Processor Hardening (Completing 100% Coverage Across All 33 AudioWorklets!)

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-audio-redwood-obsidian-coral-worklet-safety`
- **Scope (`10` files, `9 M` + `1 A`):**
  - `packages/audio/src/redwood-canopy/{start.ts,worklet.ts,redwood-canopy.test.ts}`
  - `packages/audio/src/obsidian-steppe/{start.ts,worklet.ts,obsidian-steppe.test.ts}`
  - `packages/audio/src/coral-lagoon/{start.ts,worklet.ts,coral-lagoon.test.ts}`
  - `docs/log/2026-12-10-fix-audio-redwood-obsidian-coral-worklet-safety.md`

## What changed

1. **Host lifecycle hardening (`{redwood-canopy,obsidian-steppe,coral-lagoon}/start.ts`):**
   - Upgraded `loadedModules` from `WeakMap<BaseAudioContext, Promise<void>>` to per-URL `WeakMap<BaseAudioContext, Map<string, Promise<void>>>` wrapped in `Promise.resolve().then(() => ctx.audioWorklet.addModule(href))` so distinct URLs do not collide and sync throws evict cleanly.
   - Guarded nullish/array `options`, `isContextClosed(ctx)` (`ctx.state === 'closed'`) before and after `addModule()` and post-constructor, and post-`stop()` `setSample()` mutations.
   - Added `500 ms` `STATS_TIMEOUT_MS` with `(timer as unknown as { unref?: () => void }).unref?.()` and immediate `clearTimeout` on reply / `stop()` / `onprocessorerror` / failed `postMessage()` so `stats()` never hangs forever.
   - Wired missing `created.onprocessorerror` and `try/catch` connect cleanup in `coral-lagoon/start.ts`, wrapped all `obs.error(...)` calls in `safeObsError`, unified `teardownNode()` (`onprocessorerror = null`, `port.onmessage = null`, `{ type: 'stop' }`, `port.close?.()`, `disconnect()`), and finite-clamped all impulse args (`triggerNeedleDrip`, `triggerCanopyCall`, `triggerShardClink`, `triggerColumnResonance`, `triggerShrimpSnap`, `triggerReefBubble`).

2. **Processor safety (`{redwood-canopy,obsidian-steppe,coral-lagoon}/worklet.ts`):**
   - Guarded `out[1].length >= outL.length` before stereo dispatch (preventing out-of-bounds writes when `outR` is shorter than `outL`) and replaced unsafe `out[c]?.set(outL)` (`RangeError`) with length-clamped copy loops across all three processors.
   - Guarded `sampleRate >= 8_000`, non-object/array `processorOptions`, `if (this.port)`, `!Array.isArray(msg)`, finite impulse numbers, `Array.isArray(outputs)` / `Array.isArray(out)` / `instanceof Float32Array`, and `try/catch` around `registerProcessor(...)`.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/redwood-canopy/ packages/audio/src/obsidian-steppe/ packages/audio/src/coral-lagoon/`
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`
- `node tools/check/src/cli.ts`
- `./node_modules/.bin/vitest run --root packages/audio src/redwood-canopy/ src/obsidian-steppe/ src/coral-lagoon/`

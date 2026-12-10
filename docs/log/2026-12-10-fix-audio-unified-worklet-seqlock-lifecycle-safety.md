# 2026-12-10 — Core `@arcward/audio` Unified Worklet Seqlock & Lifecycle Safety Hardening

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-audio-unified-worklet-seqlock-lifecycle-safety`
- **Scope:** `packages/audio/src/unified-worklet/{shared.ts,worklet.ts,start.ts,unified-worklet.test.ts}`

## What Changed

1. **`packages/audio/src/unified-worklet/shared.ts` & `worklet.ts`**
   - Fixed a subtle seqlock concurrency bug where `UnifiedMixerProcessor.process()` re-read `readUnifiedSeqlockSeq()` *after* `readUnifiedParamsInto()` succeeded — if the main thread published a newer update in that window, `#lastSeq` jumped ahead and silently dropped the newer update. Added optional zero-alloc `seqOut?: Int32Array` to `readUnifiedParamsInto()` so `worklet.ts` records the exact sequence number actually read.
   - Eliminated per-block `new Float32Array(n)` allocations inside `process()` for mono outputs larger than 128 frames by reusing/growing `#monoScratch` lazily once.
   - Guarded non-object/array `processorOptions`, optional `this.port`, and non-array `outputs`/`out`.
2. **`packages/audio/src/unified-worklet/start.ts`**
   - Guarded nullish/non-object `opts` in `startUnifiedAudioWorklet()`.
   - Short-circuited `ctx.state === 'closed'` before and after `loadModule()`.
   - Keyed `loadedContexts` per `(ctx, url)` so custom `workletUrl` callers don't collide.
   - Wired `created.onprocessorerror` to tear down the crashed node, resolve pending `stats()` waiters immediately, and log `obs.error` safely.
   - Cleaned up `port.onmessage = null` and `port.close?.()` in `teardownNode()` (both `stop()` and `connect()` error paths), and added `.unref?.()` on `underrunTimer` and `stats()` timeouts.
3. **`packages/audio/src/unified-worklet/unified-worklet.test.ts`**
   - Added regression coverage for exact `seqOut` capture, closed-context short-circuit, nullish `opts`, `onprocessorerror` teardown with throwing `obs.error` isolation, and `port.close()` cleanup.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/unified-worklet/`: **11 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/unified-worklet/`): **2/2 files, 12/12 PASS** (`0.0328 ms`/block TS, `29.62 us`/block WASM `1.98x` vs `0.50 ms` budget)

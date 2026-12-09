# 2026-12-09 — Fix #1659: `packages/obs` hub teardown ordering, `observeMemory` sync/post-stop guards, `recorder` `Uint16`/`Infinity` guards, and `unclean-exit` lock races

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Issue:** #1659
- **Branch:** `antigravity/fix-1659-obs-lifecycle-guards`

## What changed

1. **Hub teardown & sink snapshot safety (`packages/obs/src/hub.ts`):**
   - Snapshotted `[...sinks]` in `write()`, `flushNow()`, and `stop()` so a sink calling `hub.removeSink()` during iteration never skips the next sink.
   - Detached worker `ports` (`p.onmessage = null; ports.length = 0`), guarded `port.onmessage` on `!stopped`, and detached `attachLocal(undefined)` + set `closed = true` (guarded in `receive()`) *before* closing sinks in `stop()`, preventing records emitted during teardown from writing into already-closed sinks.
2. **`observeMemory` sync-throw & post-stop isolation (`packages/obs/src/browser-sources.ts`):**
   - Wrapped `performance.measureUserAgentSpecificMemory()` in `try/catch` inside `setInterval` and gated async `obs.gauge('mem.ua.bytes', ...)` writes on `!stopped && typeof m?.bytes === 'number'`.
3. **Recorder `Uint16Array` cap, finite `obs.count`, and non-negative `spanD` (`packages/obs/src/recorder.ts`):**
   - Capped span name registration at `MAX_SPAN_NAMES = 0xffff` (mapping overflow names to `'obs.other'`) so `Uint16Array` (`openName`/`spanName`) never silently wraps modulo `65536`; cleared `names`/`nameIds` in `stopObs()`.
   - Guarded `obs.count()` against finite increments overflowing to `±Infinity`, and clamped `spanD` to finite `>= 0`.
4. **Unclean-exit clock & Web Locks race fencing (`packages/obs/src/unclean-exit/watch.ts`):**
   - Guarded `writeMarker()` against non-finite `now()` (preventing `lastBeatAt = NaN` and `at: null` markers).
   - Added monotonic `lockGen` + `lockPending` fencing to `acquireOwnLock()`/`dropOwnLock()` so rapid `pagehide` -> `pageshow (persisted)` transitions before an in-flight Web Lock callback settles cannot stack concurrent locks or retain a stale `releaseLock`.
5. **Tests (`hub.test.ts`, `browser-sources.test.ts`, `recorder.test.ts`, `unclean-exit/watch.test.ts`):**
   - Added unit tests covering all 4 fixes.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `./node_modules/.bin/tsc --noEmit -p packages/obs/tsconfig.json`: PASS.
- `./node_modules/.bin/biome check packages/obs`: PASS (`31` files, `0` issues).
- Node Vitest `packages/obs`: PASS (`9/9` files, `83/83` tests, `760 ms`; `obs.span no sink = 7.15 ns/call` vs `50 ns` budget).
- Chromium Vitest `packages/obs`: PASS (`3/3` files, `9/9` tests, `2.33 s`; `unclean-exit heartbeat = 0.0050 ms/s` vs `0.05 ms/s` budget).

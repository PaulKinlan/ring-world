# 2026-12-09 — Fix #1898 (`apps/web/src/cairns/` async loadRing clobber race, concurrent flush() serialization & non-finite guards)

**Tool / model:** `[antigravity gemini-4-neon]`
**Issue:** `#1898`
**Branch:** `antigravity/fix-1898-web-cairns-guards`

## What changed

1. **Async `loadRing()` clobber prevention & non-finite guards (`apps/web/src/cairns/boot.ts`):**
   - Tracks `ringDirty` (reset on `loadRing()`, set on local `'place'`/`'remove'`). When `await store.load()` resolves after local placements already occurred, merges persisted cairns with local pre-load placements into a combined `RingCairnLog` and re-saves instead of overwriting `log` with the stale persisted snapshot.
   - Guards `Number.isFinite(live.tick)` during initial hydration so `NaN` cannot permanently poison `lastSimTick` / placement cooldowns.
   - Validates `isFinitePos()` before storing `lastViewPos`/`spawnAnchor`, guards `horizontalDistSq()` against degenerate `spec.circumferenceM <= 0`, and handles missing `next.spec` cleanly in `onRingChange()`.
2. **Concurrent `flush()` serialization (`apps/web/src/cairns/store.ts`):**
   - Serializes `flush()` via `inFlightFlush` and loops while `pending.size > 0`, ensuring concurrent callers (e.g. `stop()` calling `store.flush().finally(() => store.dispose())` right after `onRingChange`'s `void store.flush()`) wait for active OPFS/IDB writes to finish before `dispose()` closes `openDb`.
   - Wraps `openDb.close()` in `try/catch` inside `dispose()`.
3. **Tests (`apps/web/src/cairns/{boot.test.ts,store.test.ts}`):**
   - Added regression test in `boot.test.ts` verifying pre-load cairn placements survive async `store.load()` resolution alongside persisted cairns, and `live.tick: NaN` does not break placement.
   - Added regression test in `store.test.ts` verifying concurrent `flush()` awaits an in-flight slow OPFS write before resolving.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json` & `tsconfig.node.json`: PASS
- `./node_modules/.bin/biome check`: PASS (`4` files, `0` issues)
- `./node_modules/.bin/vite build apps/web`: PASS (`754 ms`)
- Node Vitest `src/cairns/boot.test.ts` + `src/cairns/store.test.ts`: PASS (`2/2` files, `8/8` tests)

# 2026-12-09 — Fix `#1950`: Harden `apps/web/src/gear` (`bridge.ts` & `storage.ts`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `@waterfalls`)
- **Issue:** `#1950`
- **Branch:** `antigravity/fix-1950-web-gear-guards`

## What changed

1. **`apps/web/src/gear/bridge.ts`**
   - Tracked `ringDirty` and monotonic `hydrateGen` inside `hydrateForRing()` so a slow `storage.readAsync()` resolution cannot overwrite pre-hydration player unlocks/beacons or stale cross-ring snapshots (`Ring A -> B -> A`), and so `onRingChange()` also hydrates OPFS snapshots for the newly active ring.
   - Guarded `onRingChange()` against missing `next?.spec` and non-finite `next.spawn`/`next.look`; sanitized non-finite `RingPos` coordinates in `readPose(app)`; validated non-null `actionDetail` and integer `>= 0` `lightRelayIndex` in `handleAction()`.
   - Isolated `storage.read()`, `storage.readAsync()`, `storage.write()`, `offRing()`, and listener removal throws so storage or teardown errors never break lifecycle or leave listeners dangling.
2. **`apps/web/src/gear/storage.ts`**
   - Serialized per-key OPFS writes via a coalescing queue (`scheduleOpfsWrite()`) so rapid saves never race on `handle.createWritable()` or overwrite newer snapshots out of order, and aborted `writable` via `writable.abort?.()` when `writable.write()` throws.
   - Deduplicated `unlockedLensIds`, `unlockedSuitTiers`, `beacons` (by trimmed `id`), and `repairedTransitSegments` in `normalizeGearSnapshot()`, capped `nextBeaconSeq` to `Number.MAX_SAFE_INTEGER`, and guarded `JSON.stringify()` in `write()`.
3. **`apps/web/src/gear/gear.test.ts`**
   - Added deterministic regression tests for pre-hydration OPFS clobber prevention, `onRingChange()` OPFS hydration, non-finite live poses & malformed actions, throwing storage/`offRing` isolation, and snapshot deduplication.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `@arcward/web` `tsc --noEmit` (browser + node), `biome check src/gear/`, and `vite build`: PASS
- `@arcward/web` Node Vitest (`src/gear/gear.test.ts`): PASS
- `@arcward/web` Chromium Vitest (`src/gear/gear.browser.test.ts`): PASS

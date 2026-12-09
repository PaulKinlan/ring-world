# Session Log — 2026-12-09 — Fix #1993 (`apps/web/src/presence/` guards & tests)

**Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
**Issue:** #1993 (`Closes #1993`)
**Branch:** `antigravity/fix-1993-web-presence-guards`

## What changed

Strictly inside `apps/web/src/presence/{boot.ts,store.ts,boot.test.ts,store.test.ts}`:

1. **`apps/web/src/presence/boot.ts`:**
   - **Backward sim-time rewind fixes:** fixed `maybePublishLocalHeartbeat()` (`dt >= 0 && dt < PRESENCE_HEARTBEAT_MIN_S`) and `offView` live-feed reclustering (`lastSimTimeS < lastClusterSimS || lastSimTimeS - lastClusterSimS >= RECLUSTER_LIVE_INTERVAL_S`) so backward time jumps/scrubs never silence heartbeats or live reclustering.
   - **Degenerate `activeSpec` & overflow guards:** guarded finite positive `circumferenceM`/`widthM` via `hasValidRingDims()`, wrapped extreme `pos.ts0` (`1e308`) cleanly via `safeSNorm()`, and switched `offView` movement check to overflow-safe `Math.hypot(ds, du) >= RECLUSTER_MOVE_M`.
   - **Privacy enum & payload validation:** validated `isValidPresenceVisibility()`, `isValidPresenceDistanceFilter()`, and `typeof === 'boolean'` across `onAction`, `setVisibility()`, `setFilter()`, and `setOverlayVisible()` so malformed custom events cannot bypass `'stealth'` privacy or set invalid values; used `PROTOCOL_VERSION` in `jump` messages.
   - **Feed lifecycle, hydration & teardown isolation:** added `detachFeed()` + stale-feed suppression (`feed !== nextFeed`) + `hasRealSimTime = false` reset in `bindSpec()`, guarded `ringKey()`/`makeFeed()`/`subscribe()`/`publishHeartbeat()`/`sectorOf()` throws, validated `isFinitePos()`/`isFiniteLook()`/`Number.isFinite(tick)` across initial hydration, `readViewInto()`, and `onRingChange()` (handling missing `next.spec` cleanly), guarded nullish `e`/`doc`/`documentElement` in `shouldIgnorePresenceHotkey()`, and isolated every teardown step in `stop()` via `safeCall()`.
2. **`apps/web/src/presence/store.ts`:**
   - Guarded nullish/non-object `opts` & `prefs`, empty `key`, and array JSON (`Array.isArray(parsed)`) in `load()`.
3. **`apps/web/src/presence/boot.test.ts` & `store.test.ts`:**
   - Added dedicated unit test suite `boot.test.ts` and expanded `store.test.ts` covering all regression paths.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/web typecheck`: **PASS** (browser + node)
- `pnpm --filter @arcward/web exec biome check src/presence/`: **PASS** (`4` files, `0` issues)
- `pnpm --filter @arcward/web exec vite build`: **PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/presence/store.test.ts src/presence/boot.test.ts src/flags/sky-arch-beacons.test.ts`: **PASS** (`3/3` files, `8/8` tests)

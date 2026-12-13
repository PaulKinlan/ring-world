# 2026-12-12: Track C Design 65 Phase A.2/A.4/A.5 — Worker OPFS Tile Cache, 32 MiB Prewarm Reconciliation & Quiet Offline Model Fallback (`Refs #5377, Refs #5374`)

- **Branch:** `antigravity/feat-5377-offline-opfs-reconcile` (from `origin/main` `aa3d0e88d`)
- **Design Doc:** `docs/design/65-client-first-layering-and-transport.md` (Sections 2.3 & 2.4, Phase A)
- **Owner:** `[antigravity gemini-flash-next]` (`player-controller`)

## Summary of Changes

1. **Phase A.5 — Worker OPFS Tile Cache (`apps/web/src/workers/worldgen-opfs.ts` — `470 <= 600` LOC, `worldgen-boot.ts`, `worldgen-opfs.test.ts`):**
   - Wires bounded worker-only `openOpfsTileCache` (`FileSystemSyncAccessHandle`) into `apps/web/src/workers/worldgen-boot.ts` via `withWorldgenOpfsScope` without editing `packages/worldgen` or importing `opfs-tile-cache` on main thread / skeleton / flags.
   - Maps `GEN_VERSION` deterministically to `uint32` cache versions (`computeGeneratorCacheVersion`) and hashes `ringKey` / generator tokens into colon-free `[A-Za-z0-9._-]{1,48}` keys (`buildWorldgenTileCacheKey`), encoding dry and wet `TileData` into aligned binary slots (`encodeTileDataBinary` / `decodeTileDataBinary`) well inside 64 KiB OPFS slots.
   - Intercepts `genTile` (`type: 'job'`) requests on `init.jobs` to return cached `TileData` synchronously with zero terrain recomputation (`worldgen.opfs_tile.hit`) and persists freshly generated tiles before `Transferable` buffer detachment (`worldgen.opfs_tile.miss`), while degrading silently to no-op when OPFS is absent or contended.
2. **Phase A.2 — 32 MiB Prewarm vs 160 MiB SW Cache Reconciliation (`apps/web/src/offline-cache/cache.ts` — `521 <= 600` LOC, `allowlist.ts` — `296 <= 600` LOC, `offline-cache.test.ts`):**
   - Reconciles `OFFLINE_CACHE_BUDGET_BYTES` (`32 MiB` pre-warm slice) cleanly against `SW_IMMUTABLE_MAX_BYTES` (`160 MiB`) inside shared `arcward-immutable-v1` and extracts pure URL/meta helpers into `offline-cache/allowlist.ts`.
   - Marks Service Worker Tier-1 chunks/models discovered by `sync()` or served via `getOrFetch()` with `managed: false` so `sync()` still inspects and counts live SW bucket entries (`sw.browser.test.ts` `entryCount >= 1`) while `evictOldest()` and `localStorage` meta only track and evict `offline-cache`'s own `32 MiB` pre-warm slice (`managed !== false`).
3. **Phase A.4 — Quiet Offline Model Manifest Fallback (`apps/web/src/models/boot.ts` — `587 <= 600` LOC, `models/boot.test.ts`):**
   - When `navigator.onLine === false` or `fetch` fails with a network `TypeError`, emits `obs.count('asset.manifest.offline', 1)` instead of `obs.error(...)` and continues cleanly in procedural/zero-GLB mode while preserving `obs.error` for genuine non-network failures and cached offline manifest loads.

## Checks & Measurements

- Local targeted checks passed: `biome check` (`0` issues), `tsc --noEmit` (`0` errors), `vitest run` across `worldgen-opfs.test.ts`, `opfs-tile-cache.test.ts`, `offline-cache.test.ts` (`13/13`), `models/boot.test.ts`, `integration/detmath-seed.test.ts`, `sw.browser.test.ts` + `offline-cache.browser.test.ts` (`2/2` in `1.05 s`), and `node tools/check/src/cli.ts` (`21/21` repo checks passed).
- Off-GPU strict check on Part-1 commit `69d357162`: `TURBO_FORCE=true pnpm check --strict --browser=none` passed in `29 s` (`21/21` repo checks `4.3 s`, `4/4` uncached Turbo tasks `24.132 s` — `@arcward/web` `lint` `1418` files `737 ms`, `tsc --noEmit`, `vite build`, `test:node` `380/380` files / `2325/2325` tests in `20.43 s`, `bundle-budget: passed`).
- Synced with `origin/main` prior to `[chromium-slot]` full uncached strict browser + node verification (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`; exact final commit receipt posted on PR #5542).

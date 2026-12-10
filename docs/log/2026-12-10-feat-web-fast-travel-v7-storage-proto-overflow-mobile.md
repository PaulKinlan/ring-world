# Session Log: Web Fast Travel v7 — Pre-`JSON.parse` Bookmark Byte Cap, Prototype-Safe Storage & Live Events, Overflow-Safe `ts0` Wrap, Throwing Height-Sampler Isolation & Mobile `dvh`/Tap-Target Hardening

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-web-fast-travel-v5-storage-proto-overflow-mobile`
- **Scope (`5` files, strictly `apps/web/src/fast-travel/**` + this new log):**
  - `apps/web/src/fast-travel/model.ts`
  - `apps/web/src/fast-travel/boot.ts`
  - `apps/web/src/fast-travel/fast-travel.test.ts`
  - `apps/web/src/fast-travel/fast-travel.browser.test.ts`
  - `docs/log/2026-12-10-feat-web-fast-travel-v7-storage-proto-overflow-mobile.md`

## What Changed & Real Bugs Fixed

1. **Pre-`JSON.parse` Storage Byte Cap & Prototype-Safe Bookmark Persistence (`apps/web/src/fast-travel/model.ts`):**
   - Exported `MAX_FAST_TRAVEL_STORAGE_BYTES = 131_072` and `MAX_FAST_TRAVEL_STORED_RINGS = 64` with UTF-16 fast-path + shared `TextEncoder` UTF-8 byte checks rejecting oversized `arcward.fasttravel.v1` strings BEFORE `JSON.parse`.
   - Hardened `loadFastTravelBookmarks` and `saveFastTravelBookmarks` with `isSafeStorageRingKey` (rejecting `__proto__`, `constructor`, `prototype`), `Object.hasOwn`, null-prototype `Object.create(null)` maps, and `MAX_FAST_TRAVEL_STORED_RINGS` caps, plus tightened `isValidBookmark` with `!Array.isArray` and `Object.hasOwn` across all bookmark & `pos` fields.

2. **Overflow-Safe `ts0` Wrap, Throwing Sampler Isolation & Prototype/Control-Char Live Event Hygiene (`apps/web/src/fast-travel/model.ts`):**
   - Exported overflow-safe `wrapFastTravelAbsS(pos, circumferenceM)` (`TILE_BASE_M`, `-0 -> 0`) wired into `parseFastTravelImport` (`?ts0=...` and named `ts0=...`), and guarded `isWindowStripAt` & `snapToSafeLandStripS` against non-finite `sAbsM`, `margin`, and `circumferenceM`.
   - Isolated throwing `sampleHeightM` callbacks in `safeSampleH` (`try/catch`).
   - Enforced `!Array.isArray` + `Object.hasOwn` on `extractFiniteRingPos`, `buildShelterBeaconDestination`, and `buildOnlineRelayDestination`, and stripped C0/DEL control characters from incoming live beacon `label` and relay `stationId` strings.

3. **Mobile `100dvh`, `overscroll-behavior`, `36px` Tap Targets & `Field/FieldText` Forced-Colors (`apps/web/src/fast-travel/boot.ts`):**
   - Upgraded `.aw-ft-dialog` height clamps and overlay yields from `100vh` to `100dvh`, added `overscroll-behavior: contain`, added `overflow-wrap: anywhere` on `.aw-ft-card-label`/`.aw-ft-card-meta`/`.aw-ft-status`, raised `@media (max-width: 600px)` `.aw-ft-btn`/`.aw-ft-chip`/`.aw-ft-crumb` tap height to `min-height: 36px`, and styled `.aw-ft-input` with `Field`/`FieldText` under `@media (forced-colors: active)`.

## Verification

- `./node_modules/.bin/biome check apps/web/src/fast-travel`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/fast-travel/ src/skeleton/bundle-diet.test.ts`): **2/2 files, 17/17 PASS**
- `@arcward/web` real Chromium (`--project chromium-isolated src/fast-travel/fast-travel.browser.test.ts`): **1/1 file, 3/3 PASS (`45 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,178` modules, `1.24 s`)**

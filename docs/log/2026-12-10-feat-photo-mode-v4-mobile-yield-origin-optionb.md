# 2026-12-10 — Photo Mode v4 Hardening (`apps/web/src/photo-mode/**`)

Tool / model: `antigravity gemini-4-neon`
Branch: `antigravity/feat-photo-mode-v4-mobile-yield-origin-optionb`

## What changed

Hardened `?flags=photo-mode` (`apps/web/src/photo-mode/**`) strictly inside its owned folder:

1. **Mobile `390×844` caption/toast cascade bug fix (`ui.ts`):**
   - Moved `@media (max-width: 600px) { .aw-photo-drawer { ... } }` strictly BEFORE the `:where(body:has(...)) .aw-photo-drawer` upward yield rules so mobile no longer overrides active bare-`/` `.aw-p-audio-captions` yields back down to `bottom: 12px`!
   - Added monotonic 3-tier `:where(body:has(...)) .aw-photo-drawer` yields covering `.aw-p-audio-captions` (1 & 2 pills) and `.aw-toast.aw-show` (`bottom: 120 -> 152 -> 196px`, `max-height: calc(100dvh - 216 / -248 / -292px)`).
   - Added `.aw-clean:not(.aw-photo-hide-hud) .aw-photo-overlay` Clean View parity, switched `.aw-photo-bar-top`/`.aw-photo-bar-bottom` from `100vh` to `100dvh`, added `overflow-wrap: anywhere` on `.aw-photo-biome-note`/`.aw-photo-status`, and raised `@media (max-width: 600px)` button tap height to `min-height: 36px` (zero `!important`, `@media (forced-colors: active)` last).
2. **Option B pair cap & overflow-safe `ts0 = 1e305` skylight wrap (`flavor.ts`):**
   - Exported `MAX_PHOTO_MODE_OPTION_B_PAIRS = 12` capping `resolvePhotoModeOptionBBandPairs`.
   - Exported overflow-safe `wrapPhotoModeAbsS(pos, circumferenceM)` (`TILE_BASE_M`) wired into `isPhotoModePosInOptionBWindow` so `ts0 = 1e16` preserves sub-meter precision and `ts0 = 1e305` never overflows to `NaN`.
3. **Strict `http(s)` postcard origin validation (`postcard.ts`):**
   - Replaced loose `origin !== 'null'` check in `buildPhotoPostcardCaption` with strict `http:`/`https:` URL validation (`resolveSafeOrigin`), blocking `javascript:`/`file:`/`data:` injection into PNG `tEXt` metadata and clipboard links.
4. **Stub-doc Clean View error isolation (`state.ts`):**
   - Wrapped `isUserCleanViewActive` classList checks in `try/catch` with optional chaining.

## Verification & measurements

- `./node_modules/.bin/biome check apps/web/src/photo-mode/`: **7 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/photo-mode/ src/skeleton/bundle-diet.test.ts`): **2/2 files, 11/11 PASS (`1.02 s`)**
- `@arcward/web` real Chromium (`--project chromium-isolated src/photo-mode/photo-mode.browser.test.ts`): **1/1 file, 1/1 PASS (`17 ms`, verified `390×844` mobile caption+toast `0 px` overlap, `>= 36 px` tap height, and `0 px` horizontal overflow)**
- `pnpm --filter @arcward/web build`: **PASS (`2,176` modules, `1.23 s`)**

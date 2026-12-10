# 2026-12-10 — Photo Studio v6 Hardening (`apps/web/src/photo-studio/**`)

**Tool / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)  
**Branch:** `antigravity/feat-photo-studio-v6-proto-overflow-origin-mobile`

## What changed

Hardened `?flags=photo-studio` (`apps/web/src/photo-studio/**`) across prototype-safe generator & live context parsing, overflow-safe Option B strip math, strict `http(s)` deep-link origin validation, and mobile/caption CSS layout:

1. **Prototype-safe live context event parsers & label hygiene (`apps/web/src/photo-studio/context-stamps.ts`):**
   - Exported `MAX_PHOTO_STUDIO_CONTEXT_LABEL_CHARS = 64` and zero-regex C0/DEL/C1 control-char stripper `sanitizePhotoStudioContextLabel`.
   - Replaced all direct `rec.*` reads across `arcward:building-enclosure`, `arcward:fauna-call`, and `arcward:craft-flight-envelope` with `Object.hasOwn`-guarded helpers (`readOwn`, `readOwnBool`, `readOwnFinite`, `readOwnString`) and guarded `KIND_ORDER` sorting with `Object.hasOwn`.
2. **Prototype-key leak fix, Option B parity, overflow-safe `ts0`/`s` wrap & strict origin validation (`apps/web/src/photo-studio/model.ts`):**
   - Fixed a real prototype-key bug in `formatGeneratorLabel` where `KNOWN_GENERATOR_LABELS['toString']` returned `Object.prototype.toString` (`"function toString() { [native code] }"`) onto exported PNG postcards by guarding lookup with `Object.hasOwn`.
   - Exported `MAX_PHOTO_STUDIO_OPTION_B_PAIRS = 12`, `MAX_PHOTO_STUDIO_LABEL_CHARS = 96`, `sanitizePhotoStudioText`, `resolvePhotoStudioOrigin`, and overflow-safe `wrapPhotoStudioAbsS` (`TILE_BASE_M`, `-0 -> 0`).
   - Updated `resolvePhotoStudioBandPairs` to honor explicit `bands < 2` (`0` for Option A even on `oneill-banded-v1`) and trim/lowercase defaulted `'oneill-banded-v1'` (`-> 3` pairs, capped at `12`).
   - Wired `wrapPhotoStudioAbsS` into `resolvePhotoStudioStripLabel` and `buildPostcardStamp`, and sanitized `ringKey`, `worldName`, `generatorId`, and `contextBadges`.
3. **Strict deep-link origin & mobile `box-sizing: border-box` / `dvh` / `36px` touch targets (`apps/web/src/photo-studio/boot.ts`):**
   - Hardened `buildShotDeepLink` with `resolvePhotoStudioOrigin` (strict `http:`/`https:` only, blocking `javascript:`/`file:`/`data:`) and rejected protocol-relative `//` fallback paths.
   - Added `box-sizing: border-box` on `.aw-ps-dock` & `.aw-ps-panel` (fixing real `100vw + 2px` mobile horizontal overflow), upgraded `vh -> dvh`, added `overflow-wrap: anywhere` on preview/status/note text, and added `@media (max-width: 600px)` (`width: calc(100dvw - 16px)` + `min-height: 36px` touch targets) strictly before `:where(body:has(...))` caption/toast yields and `@media (forced-colors: active)` (zero `!important`).
4. **Tests:**
   - Added v6 unit coverage in `apps/web/src/photo-studio/photo-studio.test.ts` and real Chromium `390×844` mobile zero-overflow + `>= 36px` button verification in `apps/web/src/photo-studio/photo-studio.browser.test.ts`.

## Verification

- `biome check apps/web/src/photo-studio/`: 5 files, 0 issues
- `node tools/check/src/cli.ts`: 17/17 PASS
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`src/photo-studio/ src/skeleton/bundle-diet.test.ts`): 2/2 files, 13/13 PASS (`1.54 s`)
- `@arcward/web` real Chromium (`--project chromium-isolated src/photo-studio/photo-studio.browser.test.ts`): 1/1 PASS (`36 ms`)
- `vite build` (`apps/web`): PASS (`2,178` modules, `1.30 s`)

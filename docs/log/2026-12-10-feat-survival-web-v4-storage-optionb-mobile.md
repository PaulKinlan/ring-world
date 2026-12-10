# 2026-12-10 — Web Survival v4 Hardening (`apps/web/src/survival/**`)

Tool / model: `antigravity gemini-4-neon`
Branch: `antigravity/feat-survival-web-v4-storage-optionb-mobile`

## What changed

Hardened the opt-in `?flags=survival` M5 survival, progression, audio, and Field Craft HUD modules strictly inside `apps/web/src/survival/**`:

1. **Injected `storage` isolation & pre-`JSON.parse` 256 KiB cap (`boot.ts`, `progression.ts`):**
   - Exported `MAX_SURVIVAL_STORAGE_BYTES = 262_144` and `exceedsSurvivalStorageLimit(raw)` rejecting oversized serialized payloads before `JSON.parse` in both `loadSurvivalProgressState` and `loadPackFromStorage`.
   - Wired `storage` (`opts.storage`, including `null` or injected `Storage`) into `loadPackFromStorage` and `savePackToStorage` across all 6 call sites (`resetForRing`, `onSurvivalAction`, `performFieldAction`, `onInventoryAction`, `onRingChange`, `stop`), eliminating silent `globalThis.localStorage` leaks when `opts.storage` is customized or disabled.
2. **Unknown field-action relay consumption fix & own-property event guards (`boot.ts`, `progression.ts`):**
   - Fixed `performFieldAction` falling through an untagged `else` branch into `repairTransitRelay` on unrecognized action strings (previously `{ action: 'bogus' }` could consume a crafted `transit-relay-kit` and repair a relay); unknown actions now return `{ ok: false, action, message: 'Unknown survival field action.' }` and `onFieldAction` allow-lists only the 6 valid `SurvivalFieldActionKind` values.
   - Enforced `Object.hasOwn` and `!Array.isArray` across `parseSurvivalBuildingEnclosure`, `parseSurvivalEcologyEvent`, `parseSurvivalCraftEnvelope`, `loadSurvivalProgressState`, `onSurvivalAction`, `onFieldAction`, `onInventoryAction`, `onWeatherUpdate`, and `simChannel.on`.
3. **Option B strip cap, overflow-safe `ts0` wrap/delta & timestamp sanitization (`progression.ts`, `boot.ts`):**
   - Exported `MAX_SURVIVAL_OPTION_B_STRIPS = 24` (`12+12` pairs) capping `resolveSurvivalOptionBStripCount` so extreme `bands: 1e9` cannot blow out modulo or HUD badge labels.
   - Upgraded `resolveSafeAbsS` to modular tile arithmetic (`TILE_BASE_M`) preserving sub-meter precision at large finite `ts0` (`1e16`) and preventing `Infinity` at `1e305`; exported `resolveSafeDeltaS` and wired it through `computeShelterDistanceM`, `sampleNow`, and `isNearCampShelter`.
   - Sanitized non-finite `nowMs`, `groundH`, and `waterLevelM` in `performFieldHarvest`, `deployShelterBeacon`, and `repairTransitRelay`.
4. **Hard-vacuum audio silence fix (`audio.ts`):**
   - Gated `shouldHandleBeActive` on `if (!hasAir) return false;` immediately after `if (params.pressurized) return true;` so unpressurized hard vacuum (`airDensity === 0`, `pressurized === false`) stays strictly dormant (`0` Web Audio nodes) even under severe cold/hypoxia stress (`warmth = 5, oxygen = 5`).
5. **Mobile `390×844` overflow & tap-target polish (`field-hud.ts`):**
   - Added `overflow: hidden; text-overflow: ellipsis;` on `.aw-sf-trigger` and `min-width: 0; overflow-wrap: anywhere;` on `.aw-sf-meta`, `.aw-sf-row`, `.aw-sf-row-label`, `.aw-sf-row-detail`, and `.aw-sf-status`.
   - Added a `@media (max-width: 600px)` tap-target rule after base button rules raising `.aw-sf-trigger`, `.aw-sf-btn`, `.aw-sf-btn-primary`, and `.aw-sf-craft-btn` to `min-height: 36px` without overriding `:where(body:has(...))` dialog height yields; preserved zero `!important` and `@media (forced-colors: active)` last.

## Verification & measurements

- `./node_modules/.bin/biome check apps/web/src/survival/`: **8 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/survival/ src/skeleton/bundle-diet.test.ts`): **4/4 files, 19/19 PASS (`1.15 s`; `sampleNow = 6.98 µs/poll` normalised vs `400 µs` budget)**
- `@arcward/web` real Chromium (`--project chromium-isolated src/survival/survival-loop.browser.test.ts`): **1/1 file, 1/1 PASS (`23 ms`, verified `390×844` `>= 36 px` mobile tap height, captions+toast dialog height yield, and `0 px` horizontal overflow)**
- `pnpm --filter @arcward/web build`: **PASS**

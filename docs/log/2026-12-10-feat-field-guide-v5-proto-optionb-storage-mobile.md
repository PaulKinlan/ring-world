# 2026-12-10 — Field Guide v5 Hardening (`apps/web/src/field-guide/**`)

**Tool / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)  
**Branch:** `antigravity/feat-field-guide-v5-proto-optionb-storage-mobile`

## What changed

Hardened `?flags=field-guide` (`apps/web/src/field-guide/**`) across live event parsing, storage persistence, Option B circumferential math, controller fault isolation, and mobile/caption CSS layout:

1. **Prototype-safe live event parsing & label hygiene (`apps/web/src/field-guide/live-discoveries.ts`):**
   - Added `MAX_FIELD_GUIDE_LIVE_LABEL_CHARS = 80`, `sanitizeFieldGuideLiveLabel`, and own-property helpers (`readOwn`, `readOwnBool`, `readOwnFinite`, `readOwnString`) using `Object.hasOwn` across all 7 live discovery event handlers (`arcward:fauna-call`, `arcward:ecology`, `arcward:transit-relay-repaired`, `arcward:building-enclosure`, `arcward:dig-salvage-yield`, `arcward:craft-flight-envelope`, `arcward:system-space-render`) so inherited prototype keys cannot spoof live highlights.
   - Stripped C0/DEL/C1 control characters and capped dynamic labels at 80 characters.
   - Guarded `DISCOVERY_ORDER` sorting with `Object.hasOwn`.
2. **Pre-`JSON.parse` byte cap, overflow-safe Option B wrap & sanitized labels (`apps/web/src/field-guide/entries.ts`):**
   - Exported `MAX_FIELD_GUIDE_OPTION_B_PAIRS = 12`, `MAX_FIELD_GUIDE_STORAGE_BYTES = 16_384`, `MAX_FIELD_GUIDE_LABEL_CHARS = 96`, `sanitizeFieldGuideLabel`, and `wrapFieldGuideAbsS`.
   - Enforced `raw.length > MAX_FIELD_GUIDE_STORAGE_BYTES` before `JSON.parse` in `loadDiscoveredMilestones` and checked `Object.hasOwn(raw, 'discovered')` in `normalizeDiscoveredMilestones`.
   - Updated `wrapFieldGuideAbsS` to wrap both `pos.ts0` and `pos.s` modulo `circumferenceM` (normalizing `-0 -> 0`) so extreme `ts0 = 1e305` / `s = 1e308` or non-finite inputs never overflow.
   - Sanitized `spec.name` and custom `spec.generator` IDs before rendering or building clipboard field notes.
3. **Controller isolation, stale placeholder fix & mobile/caption CSS (`apps/web/src/field-guide/boot.ts`):**
   - Fixed the stale biome searchbox placeholder (`"Search 24 biome profiles..."` -> dynamically interpolated `` `Search ${FIELD_GUIDE_BIOME_PROFILES.length} biome profiles...` `` matching all 26 live biome profiles).
   - Hardened `resolveWeatherSeverity` with `Object.hasOwn` and sanitized severity strings.
   - Wrapped `app.readLiveView?.()` in `try/catch` inside `readCurrentContext`.
   - Filtered `storage` events by `storageEv.storageArea` when present so unrelated `Storage` areas do not trigger spurious reloads.
   - Updated `.aw-fg-dialog` to `max-height: min(82dvh, 680px)`, added `overflow-wrap: anywhere` to card/header/badge/KV text, moved `@media (max-width: 600px), (max-height: 560px)` after `.aw-fg-search` with `flex-wrap: wrap` on `.aw-fg-head` and `min-height: 36px` touch targets, and added `:where(body:has(.aw-p-audio-captions:not([hidden])), body:has(.aw-toast.aw-show)) .aw-fg-dialog` height yield (zero `!important`, `@media (forced-colors: active)` and Clean View preserved at the end).
4. **Tests:**
   - Added v5 unit coverage in `apps/web/src/field-guide/field-guide.test.ts` and real Chromium assertions (26-biome placeholder, 390×844 mobile zero horizontal overflow, `>= 36px` mobile buttons/tabs, and live audio-caption `max-height` yield) in `apps/web/src/field-guide/field-guide.browser.test.ts`.

## Verification

- `biome check apps/web/src/field-guide/`: 5 files, 0 issues
- `node tools/check/src/cli.ts`: 17/17 PASS
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`src/field-guide/ src/skeleton/bundle-diet.test.ts`): 2/2 files, 13/13 PASS (`1.15 s`)
- `@arcward/web` real Chromium (`--project chromium-isolated src/field-guide/field-guide.browser.test.ts`): 1/1 PASS (`146 ms`)
- `vite build` (`apps/web`): PASS (`2,176` modules, `1.35 s`)

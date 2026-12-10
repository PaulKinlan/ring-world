# Session Log: Web Lore Decoder v2 — O'Neill Option B Glass-Bay Exclusion, Pre-Parse Store Caps, Prototype-Safe MessagePort Bridge & Clean/IME Guards

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-web-lore-decoder-v2-optionb-store-bridge-guards`
- **Scope:** `apps/web/src/lore-decoder/{store.ts,render-bridge.ts,boot.ts,boot.test.ts,render-bridge.test.ts}`

## Summary of Changes

1. **Pre-`JSON.parse` Byte Cap, Prototype Safety, Control-Char Hygiene & Ring-Cap Eviction (`apps/web/src/lore-decoder/store.ts`):**
   - Exported `MAX_LORE_STORE_BYTES = 65_536`, `MAX_LORE_MEMORY_RINGS = 64`, and `MAX_LORE_STUDIED_SITES = 256`.
   - Enforced a pre-`JSON.parse` UTF-16 length check and shared `TextEncoder` UTF-8 byte cap in `createBrowserLoreStore.load()`, returning empty progress cleanly on oversized payloads before parsing.
   - Applied `Object.hasOwn` checks to `version`, `sightings`, `decoded`, and `studiedSites` in `sanitizeLoreProgress()` to reject inherited prototype properties.
   - Bounded `studiedSites` parsing to `MAX_LORE_STUDIED_SITES` entries, stripped C0/C1/DEL control characters from site IDs, and added FIFO ring eviction past `MAX_LORE_MEMORY_RINGS` in `createMemoryLoreStore()`.

2. **Prototype-Safe MessagePort Bridge with Strict Item/Concept Caps (`apps/web/src/lore-decoder/render-bridge.ts`):**
   - Exported `MAX_LORE_BRIDGE_ITEMS = 256`, `MAX_LORE_BRIDGE_CONCEPTS = 24`, and `MAX_LORE_BRIDGE_ITEM_CONCEPTS = 16`.
   - Enforced `Object.hasOwn` on plain `data` and `data.state` objects (never on DOM `MessageEvent` wrappers) in `isLoreInscriptionsPortMessage` and `onPortMessage`.
   - Added `sanitizeBridgeItems` and `sanitizeBridgeConcepts` to filter malformed/non-finite/prototype-tainted payloads and cap array sizes before invoking subscribers.
   - Isolated `obs.error` inside `try/catch` so telemetry errors never break worker teardown or bridge recovery.

3. **O'Neill Option B Glass-Bay Exclusion, Overflow-Safe `deltaS` & Clean/IME Hotkey Guards (`apps/web/src/lore-decoder/boot.ts`):**
   - Exported `LORE_OPTION_B_SEAM_MARGIN = 0.04`, `resolveLoreOptionBBandPairs()`, and `isLorePosInOptionBWindow()` (normalizing defaulted `'oneill-banded-v1'` cylinders to `3` pairs and preserving explicit Option A `bands <= 1` as `0`).
   - Filtered O'Neill Option B glass-bay anchors and landmarks out of `scanSiteInscriptions()` so players never receive lore inscription prompts inside glass window strips or seams.
   - Added overflow-safe `safeLoreDeltaS()` in `scanSiteInscriptions()` and `refreshNow()` to prevent `Infinity`/`NaN` wrap distance math on extreme tile indices.
   - Upgraded `shouldIgnoreLoreHotkey()` to guard IME composition (`keyCode === 229`), `try/catch` around `composedPath()`, `body.aw-clean`, and `.aw-clean`.
   - Enforced `Object.hasOwn` on plain `CustomEvent.detail` in `onAction` and `SimToMain` payloads in `offSim`.

4. **Regression Tests (`apps/web/src/lore-decoder/{boot.test.ts,render-bridge.test.ts}`):**
   - Added unit tests covering Option B glass-bay exclusion (including standing inside a glass bay returning `0` inscriptions), pre-`JSON.parse` byte cap, prototype pollution safety, control-char stripping, FIFO ring eviction, IME `keyCode === 229` and `.aw-clean`/`body.aw-clean` hotkey suppression, and MessagePort item/concept capping and filtering.

## Verification

- `./node_modules/.bin/biome check --write apps/web/src/lore-decoder`: **6 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root apps/web --project node src/lore-decoder/ src/skeleton/bundle-diet.test.ts`: **3/3 files, 14/14 PASS (`1.07 s`; `refreshNow = 0.2429 ms/call` vs `0.5 ms` real CPU budget)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,178` modules, `1.18 s`)**

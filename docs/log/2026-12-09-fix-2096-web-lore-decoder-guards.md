# 2026-12-09 — Fix #2096: harden `apps/web/src/lore-decoder` hotkey, scan, render-bridge, and store guards

Tool / model: `antigravity gemini-4-neon` (swarm worker `@waterfalls`)  
Issue: `#2096`  
Branch: `antigravity/fix-2096-web-lore-decoder-guards`

## What changed

Strictly inside `apps/web/src/lore-decoder/{boot.ts,render-bridge.ts,store.ts,boot.test.ts,render-bridge.test.ts}`:

1. **`boot.ts`**
   - `shouldIgnoreLoreHotkey()`: fixed stub-document bug where `doc.querySelector?.('.aw-ui.aw-clean') !== null` evaluated `undefined !== null === true` on minimal documents lacking `querySelector`, added nullish `e`/`doc` guards, and honored `.aw-ui[hidden]`.
   - `attachLoreDecoder()`: sanitized `opts.intervalMs` (preserving `0` for deterministic tests, falling back to `LORE_SCAN_INTERVAL_MS` on `NaN`/`Infinity`/negative, clamping positive finite values to `[16, 60_000]`) and guarded nullish `opts`.
   - `absSFromPos()`: added component-wise tile-count modulo wrapping on extreme finite `pos.ts0` (`1e308`) and degenerate `circumferenceM <= 0`, plus non-negative `sectorIdx` in `siteId`.
   - `hydrateRing()`, `scanSiteInscriptions()`, `currentViewPos()`, `persistProgress()`, `studyInscription()`, `onAction()`, `onRingChange()`: guarded degenerate specs, non-finite coordinates, throwing `worldgen`/`store`/`app`/`obs` seams, capped in-memory `studiedSites` at `256`, and isolated every teardown step in `stop()` via `safeCall()`.

2. **`render-bridge.ts`**
   - `bindPort()`: added early return when `activePort === port` to avoid duplicate `'message'` listeners, and isolated `removeEventListener`/`close`/`start`.
   - `onPortMessage()`: validated `state.history` object/null shape before caching.
   - `onRing()` & `onPasses()`: guarded `ringKey()` and non-array `passes` so `baseHooks` always runs cleanly.

3. **`store.ts`**
   - `sanitizeLoreProgress()`: rejected array `sightings` and normalized non-string `ringKey`.
   - `createMemoryLoreStore()`: guarded nullish/malformed records via `sanitizeLoreProgress()`.
   - `createBrowserLoreStore(storage)`: honored explicit `storage === null` without touching `window.localStorage`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `@arcward/web` `tsc --noEmit` (browser + node): PASS
- `./node_modules/.bin/biome check apps/web/src/lore-decoder`: PASS
- `@arcward/web` `vite build`: PASS
- Node `vitest run --project node src/lore-decoder/boot.test.ts src/lore-decoder/render-bridge.test.ts`: PASS

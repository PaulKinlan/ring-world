# 2026-12-09 — Harden `apps/web/src/flag-hub/{boot,url}` and `apps/web/src/weather/hud` guards

Tool / model: `antigravity gemini-4-neon` (swarm worker `@waterfalls`)  
Branch: `antigravity/fix-web-flag-hub-guards`

## What changed

Strictly inside `apps/web/src/flag-hub/{boot.ts,url.ts,boot.test.ts,url.test.ts}` and `apps/web/src/weather/{hud.ts,hud.test.ts}` (100% disjoint from `weather/boot.{ts,test.ts}` and all open PRs):

1. **`apps/web/src/flag-hub/boot.ts`**
   - `shouldIgnoreFlagHubHotkey()`: fixed stub-document bug where `doc.querySelector?.('.aw-ui.aw-clean') !== null` evaluated `undefined !== null === true` when `querySelector` is absent; added nullish `e`/`doc` guards and `.aw-ui[hidden]`.
   - `attachFlagHub()`: guarded nullish `opts`, validated `opts.availableFlags` via `sanitizeCatalog()`, guarded nullish/non-iterable `rawFlags` in `applyFlags()`, nullish `ev` in `onApply()`, and isolated `allFlags()`, `parseFlags()`, `obs.event()`, `opts.navigate()`, `win.location.assign()`, `emitEvent()`, and every teardown step in `stop()` via `safeCall()`.

2. **`apps/web/src/flag-hub/url.ts`**
   - `sanitizeFlagList()`: guarded nullish, non-iterable, and raw string inputs (preventing strings from iterating into single-letter flags).
   - `buildFlagHubUrl()`: guarded nullish `app`, throwing `readCurrentView()`/`readLiveView()`/`addressFromView()`/`formatAddress()`, malformed `view.look`/`view.pos`, non-string `pathname`/`search`/`hash`, and normalized bare hash fragments with a leading `#`.

3. **`apps/web/src/weather/hud.ts`**
   - `isCleanView()`: fixed stub-document bug where `doc.querySelector?.('.aw-ui.aw-clean') !== null` evaluated `undefined !== null === true` (forcing `visible = false`), and added `.aw-ui[hidden]`.
   - `attachSynopticWeatherHud()`: sanitized `opts.intervalMs` (preserving `0`, defaulting on `NaN`/`Infinity`/negative, clamping positive finite values to `[16, 60_000]`), guarded nullish `opts`, throwing `win.matchMedia()`, `sharedMainRingContext()`, `weatherInto()`, `obs.event()`, `emitWeatherHudEvent()`, nullish `next?.spec` in `onRingChange()`, and isolated every teardown step in `stop()` via `safeCall()`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/biome check apps/web/src/flag-hub apps/web/src/weather/hud.ts apps/web/src/weather/hud.test.ts`: PASS (`8` files, `0` issues)
- `@arcward/web` `tsc --noEmit` (`tsconfig.json` & `tsconfig.node.json`): PASS
- `@arcward/web` `vite build`: PASS (`650 ms`)
- Node `vitest run --project node src/flag-hub/{boot,url,catalog}.test.ts src/weather/hud.test.ts`: PASS (**4/4 files, 16/16 tests**, `buildFlagHubUrl: 0.0102 ms/call` vs `0.05 ms`, `sampleNow: 0.00728 ms/poll` vs `0.50 ms`)

# 2026-12-10 — Orbital & Megastructure Trio Hardening (`chord-drive`, `starship-docks`, `orbital-relays`)

Tool / Model: `[antigravity gemini-4-neon]`
Branch: `antigravity/feat-orbital-megastructure-trio-hardening`

## Summary

Cohesive hardening pass across three orbital/megastructure feature modules in `apps/web/src/`, closing **two** real test gaps with brand-new test suites:
- `apps/web/src/chord-drive/{boot,chord-drive.test}.ts`
- `apps/web/src/starship-docks/{boot,render-bridge,starship-docks.test}.ts` (brand-new test suite)
- `apps/web/src/orbital-relays/{boot,render-bridge,orbital-relays.test}.ts` (brand-new test suite)

## Real Bugs Fixed & Hardening Applied

1. **`apps/web/src/chord-drive/boot.ts`:**
   - Exported overflow-safe `wrapChordAbsS(pos, circM)` and `safeChordDeltaS(from, to, circM)` (`TILE_BASE_M` modular reduction, finite at `ts0 = 1e305`, `s = 1e308`, normalizing `-0 -> 0`), replacing raw `deltaPosS` calls in `resolveChordAimTarget` and `sampleNow`.
   - Upgraded `shouldIgnoreChordHotkey` to walk the full `composedPath()` in `try/catch`, guard IME `keyCode === 229`, check `doc.body.classList.contains('aw-clean')` & `.aw-clean`, and isolate `hasOpenModalDialog(doc)` in `try/catch`.
   - Added `visibilitychange` listener pausing/resuming flight `requestAnimationFrame` and skipping idle `setInterval` polls while the tab is hidden (eliminating hidden-tab CPU burn).
   - Hardened `isFinitePos`, `resolveChordAimTarget`, `attachChordDrive`, `readCurrentMode`, and `onAction` (`Object.hasOwn` + `!Array.isArray`) against malformed/array inputs and throwing host reads.
2. **`apps/web/src/starship-docks/{boot,render-bridge}.ts`:**
   - Exported `isSuitableForStarshipDocks` with array guard and trimmed lowercase `'wrecked'` normalization.
   - Guarded nullish/array `opts` (`safeOpts`), `app?.spec`, `app?.onRingChange`, `obs.event`, `matchMedia`, `sender.*`, and isolated each cleanup in `stop()` so one throwing teardown step never leaks listeners or ports.
   - Exported `isStarshipDocksPortMessage`, enforced `Object.hasOwn` (`ownProp`) across `sanitizeStarshipDocksConfig`, `onPortMessage`, and port handshakes, guarded nullish/array `baseHooks`/`prev`/`setConfig(opts)`, and closed the test gap with brand-new `starship-docks.test.ts`.
3. **`apps/web/src/orbital-relays/{boot,render-bridge}.ts`:**
   - Fixed unhandled `app.started` promise rejection (`Promise.resolve(app.started).then(...).catch(() => {})`).
   - Guarded nullish/array `opts` (`safeOpts`), `setRelaysState(patch)`, `onSystemSpaceRender`, `onRelaysStateEvent` (preserving existing fields without clobbering on partial own-prop updates), and isolated each `stop()` cleanup step.
   - Exported `MAX_ORBITAL_RELAYS_RING_KEY_CHARS = 256` and `isOrbitalRelaysPortMessage`; enforced `Object.hasOwn` (`ownProp`), `-0 -> 0` normalization, bounded `ringKey.length <= 256`, nullish/array `baseHooks` & `port`, and closed the test gap with brand-new `orbital-relays.test.ts`.

## Verification

- `./node_modules/.bin/biome check apps/web/src/chord-drive/ apps/web/src/starship-docks/ apps/web/src/orbital-relays/`: **8 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `./node_modules/.bin/tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `pnpm --filter @arcward/web exec vitest run --project node src/chord-drive/ src/starship-docks/ src/orbital-relays/ src/skeleton/bundle-diet.test.ts`: **4/4 files, 15/15 PASS (`959 ms`; `sampleNow normalised=0.00049 ms/call`, budget `0.05 ms`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,186` modules)**

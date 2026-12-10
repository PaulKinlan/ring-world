# 2026-12-10 — Chord Arc, Instant Class Switch & Thermals Trio Hardening (`chord-arc`, `instant-class-switch`, `thermals`)

Tool / Model: `[antigravity gemini-4-neon]`
Branch: `antigravity/feat-arc-switch-thermals-trio-hardening`

## Summary

Cohesive hardening pass across three flight/world-switch modules in `apps/web/src/`:
- `apps/web/src/chord-arc/{boot,render-bridge,chord-arc.test}.ts`
- `apps/web/src/instant-class-switch/{bridge,swap,transform,swap.test,transform.test}.ts`
- `apps/web/src/thermals/{boot,boot.test}.ts`

## Real Bugs Fixed & Hardening Applied

1. **`apps/web/src/chord-arc/`:**
   - Fixed `pollMs: NaN` busy-loop bug (`Math.max(100, NaN)` evaluated to `NaN` -> `0 ms` interval) by validating `typeof rawPollMs === 'number' && Number.isFinite(rawPollMs)` and clamping to `[100, 60_000]`.
   - Hardened `shouldIgnoreChordArcKeyEvent` with nullish guards, IME `keyCode === 229`, `defaultPrevented`, full `composedPath()` walk in `try/catch`, `doc.activeElement`, Clean View (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, `.aw-clean`), `[aria-modal="true"]:not([hidden])`, and `try/catch` around `hasOpenModalDialog`.
   - Added `visibilitychange` + `isDocHidden()` guard so background tabs skip `setInterval` scenic polls; guarded `safeOpts`, `planToChordArcPayload`, `buildScenicChordArc`, `onChordDriveEvent` (`Object.hasOwn`), `readPoseFromApp`, and isolated each cleanup in `stop()`.
   - Exported `CHORD_ARC_PORT_KEY`, `MAX_CHORD_ARC_RING_KEY_CHARS = 256`, and `isChordArcPortMessage`; enforced `Object.hasOwn` (`ownProp`), `-0 -> 0` normalization, bounded `ringKey.length <= 256`, and nullish/array `baseHooks`/`port` guards in `render-bridge.ts`.
2. **`apps/web/src/thermals/boot.ts`:**
   - Exported overflow-safe `wrapThermalsAbsS(pos, circM)` and `safeThermalsDeltaS(from, to, circM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`) replacing raw `deltaPosS` in `safeHorizontalDist` and `sampleNow`.
   - Upgraded `shouldIgnoreThermalsHotkey` to walk the full `composedPath()` in `try/catch`, check `doc.body.classList.contains('aw-clean')` & `.aw-clean`, and isolate `hasOpenModalDialog`.
   - Added `visibilitychange` + `isDocHidden()` guard pausing 10 Hz `setInterval` polling when the tab is hidden; guarded `safeOpts` (zero raw `opts.` leaks), array `pos`/`spec`, throwing `readLiveView`/`readCurrentView`/`collectThermalColumns`/`obs.event`/`dispatchEvent`.
3. **`apps/web/src/instant-class-switch/`:**
   - Exported overflow-safe `wrapHotSwapAbsS(pos, circM)` wired into `projectRingSpawn`, rejecting array `oldSpec`/`newSpec`/`pos`.
   - Hardened `appendKeptQueryExtras` with `Object.hasOwn` (`ownProp`) and ASCII control-char stripping on `hash` fragments.
   - Guarded array `opts`/`swapOpts` in `swap.ts` and array `app` in `bridge.ts`.

## Verification

- `./node_modules/.bin/biome check apps/web/src/chord-arc/ apps/web/src/instant-class-switch/ apps/web/src/thermals/`: **10 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `./node_modules/.bin/tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `pnpm --filter @arcward/web exec vitest run --project node src/chord-arc/ src/instant-class-switch/ src/thermals/ src/skeleton/bundle-diet.test.ts`: **5/5 files, 27/27 PASS (`stationary sampleNow: 2.92 us/call`, budget `50 us`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,186` modules, `1.13 s`)**

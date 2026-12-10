# 2026-12-10 — Sky & Warp Trio Hardening (`sky-trails`, `sky-riders`, `warp-streaks`)

Tool / Model: `[antigravity gemini-4-neon]`
Branch: `antigravity/feat-sky-warp-trio-hardening`

## Summary

Cohesive hardening pass across three sky/flight visual modules in `apps/web/src/`, closing **two** real test gaps with brand-new test suites:
- `apps/web/src/sky-trails/{traffic,render-bridge,boot,trails.test}.ts`
- `apps/web/src/sky-riders/{boot,render-bridge,sky-riders.test}.ts` (brand-new test suite)
- `apps/web/src/warp-streaks/{boot,render-bridge,warp-streaks.test}.ts` (brand-new test suite)

## Real Bugs Fixed & Hardening Applied

1. **`apps/web/src/sky-trails/`:**
   - Exported overflow-safe `wrapSkyTrailsAbsS(pos, circM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`) and bounded `timeS` drift via `floorMod(timeS, 86_400 * 365)`; rejected array `spec`/`observerPos`.
   - Fixed `isSkyTrailsPortMsg` (now exported `isSkyTrailsPortMessage`) which previously skipped `Object.hasOwn`, `!Array.isArray`, and `typeof port.addEventListener === 'function'`; exported `MAX_SKY_TRAILS_RING_KEY_CHARS = 256`; enforced `Object.hasOwn` (`ownProp`) across `sanitizeSkyTrailItem` and `handlePayload`; guarded nullish/array `baseHooks`, `scope?.addEventListener`, and `port`.
   - Exported `SKY_TRAILS_CSS` completing all 5 Clean View selectors + mobile `@media (max-width: 680px)` `100dvw` / `min-height: 36px` touch targets before `forced-colors` (`forced-color-adjust: auto`, zero `!important`); upgraded `<style>` cleanup to `WeakMap<Document, number>` ref-counting.
   - Added `visibilitychange` + `!visible` rAF pause/resume (fixing 60 Hz idle CPU burn in hidden tabs), headless `!doc` dormant fallback, `safeOpts` (zero raw `opts.` leaks), full `composedPath()` walk, `body.aw-clean`/`.aw-clean` in `isCleanViewActive`, and isolated `stop()` teardown.
2. **`apps/web/src/sky-riders/`:**
   - Exported `isHabitableForSkyRiders` with array guard and trimmed lowercase `'wrecked'` normalization; guarded `safeOpts`, `app?.spec`, `app?.onRingChange`, `obs.event`, `matchMedia`, `sender.*`, and isolated `stop()` teardown.
   - Exported `isSkyRidersPortMessage`; enforced `Object.hasOwn` (`ownProp`) across `sanitizeSkyRidersConfig`, `onPortMessage`, and port handshakes; guarded nullish/array `prev`, `baseHooks`, `scope?.addEventListener`, and `setConfig(opts)`; closed test gap with brand-new `sky-riders.test.ts`.
3. **`apps/web/src/warp-streaks/`:**
   - Fixed unhandled `app.started` promise rejection (`Promise.resolve(app.started).then(...).catch(() => {})`).
   - Exported overflow-safe `wrapWarpStreaksAbsS(pos, circM)` & `safeWarpStreaksDeltaS(from, to, circM)` replacing raw `deltaPosS` (fixing `ts0 = 1e305` overflow).
   - Fixed `NaN` leak in `focusOffsetX` when `craft.rollRad` is non-finite (`Number.isFinite` guards on `speedMps`/`altAglM`/`rollRad`).
   - Added `visibilitychange` rAF pause/resume (eliminating 60 Hz idle CPU burn in hidden tabs), `safeOpts`, `readCurrentView`/`readLiveView` `try/catch`, and isolated `stop()` teardown.
   - Exported `MAX_WARP_STREAKS_RING_KEY_CHARS = 256` and `isWarpStreaksPortMessage`; enforced `ownProp` across `sanitizeWarpStreaksMotion`, `onPortMessage`, and port handshakes; guarded nullish/array `baseHooks`/`port`; closed test gap with brand-new `warp-streaks.test.ts`.

## Verification

- `./node_modules/.bin/biome check apps/web/src/sky-trails/ apps/web/src/sky-riders/ apps/web/src/warp-streaks/`: **10 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `./node_modules/.bin/tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `pnpm --filter @arcward/web exec vitest run --project node src/sky-trails/ src/sky-riders/ src/warp-streaks/ src/skeleton/bundle-diet.test.ts`: **4/4 files, 12/12 PASS**
- `pnpm --filter @arcward/web build`: **PASS (`2,186` modules, `1.25 s`)**

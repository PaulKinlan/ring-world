# 2026-12-10 — Craft Flight Trio Hardening (`craft-sonic-cone`, `craft-slipstream`, `craft-boost-gates`)

Tool / Model: `[antigravity gemini-4-neon]`
Branch: `antigravity/feat-craft-flight-trio-hardening`

## Summary

Cohesive hardening pass across three craft-flight feature modules in `apps/web/src/`:
- `apps/web/src/craft-sonic-cone/{boot,render-bridge,craft-sonic-cone.test}.ts` (includes a brand-new unit test suite closing a real test gap)
- `apps/web/src/craft-slipstream/{wake,render-bridge,boot,slipstream.test}.ts`
- `apps/web/src/craft-boost-gates/{session,render-bridge,boot,session.test,boot.test}.ts`

## Real Bugs Fixed & Hardening Applied

1. **`apps/web/src/craft-sonic-cone/`:**
   - Exported overflow-safe `wrapSonicConeAbsS(pos, circM)` (`TILE_BASE_M` modular reduction, finite at `ts0 = 1e305`, `s = 1e308`, normalizing `-0 -> 0`).
   - Rejected array `spec`/`viewPos`/`craft` in `buildSonicConeStateSample` and guarded nullish/array `opts` (`safeOpts`) in `attachCraftSonicCone`.
   - Isolated `readCurrentView`, `obs.event`, `sender.*`, `subscribeCraftTelemetry`, `readLatestCraftTelemetry`, `onRingChange`, `matchMedia`, and `stop()` teardown in `try/catch`.
   - Exported `MAX_CRAFT_SONIC_CONE_RING_KEY_CHARS = 256` & `isCraftSonicConePortMessage`; enforced `Object.hasOwn` (`ownProp`) across `sanitizeSonicConeCraft` & `onPortMessage`, capped `ringKey.length <= 256`, and guarded nullish/array `baseHooks` & `scope?.addEventListener`.
   - Added brand-new `apps/web/src/craft-sonic-cone/craft-sonic-cone.test.ts`.
2. **`apps/web/src/craft-slipstream/`:**
   - Exported overflow-safe `wrapSlipstreamAbsS(pos, circM)`; fixed real `NaN` leak when `craft.rollRad` is non-finite; rejected array `spec`/`viewPos`/`craft`.
   - Exported `MAX_CRAFT_SLIPSTREAM_RING_KEY_CHARS = 256` & `isCraftSlipstreamPortMessage`; enforced `ownProp` (`Object.hasOwn`) across `sanitizeSlipstreamNodeItem`, `sanitizeSlipstreamCraft`, and `onPortMessage`; guarded nullish/array `baseHooks` & `scope?.addEventListener`.
   - Exported `CRAFT_SLIPSTREAM_CSS`; upgraded stylesheet to `WeakMap<Document, number>` ref-counting; completed all 5 Clean View selectors + mobile `100dvw`/`36px` touch targets before `forced-colors` (`forced-color-adjust: auto`, zero `!important`).
   - Added `visibilitychange` + `!visible` rAF pause/resume (fixing 60 Hz idle CPU burn in hidden tabs), added `body.aw-clean`/`.aw-clean` in `isCleanViewActive` & full `composedPath()` walk, guarded headless `!doc` and nullish/array `opts` (`safeOpts`), and isolated callbacks/teardown.
3. **`apps/web/src/craft-boost-gates/`:**
   - Fixed real `TypeError` crash on `null` pass entry in `takesCraftBoostGates` (`render-bridge.ts`).
   - Exported `MAX_BOOST_GATES_STORAGE_BYTES = 256`, `wrapBoostGateAbsS(pos, circM)`, and `safeBoostGateDeltaS(from, to, circM)` (fixing `ts0 = 1e305` overflow in `buildBoostCourse` & `segmentPassesThroughGate`); guarded array `origin`/`prev`/`cur`/`gate`; bounded & `Object.hasOwn`-guarded `loadBestCourseTimeS`.
   - Exported `MAX_CRAFT_BOOST_GATES_RING_KEY_CHARS = 256` & `isCraftBoostGatesPortMessage`; enforced `ownProp`, `-0 -> 0` normalization, and nullish/array `baseHooks` & `scope?.addEventListener`.
   - Exported `CRAFT_BOOST_GATES_CSS`; upgraded stylesheet from leaked forever to `WeakMap<Document, number>` ref-counting; completed all 5 Clean View selectors + mobile `100dvw`/`36px` touch targets before `forced-colors`; added `visibilitychange` rAF pause/resume (fixing 60 Hz idle CPU burn); added `body.aw-clean`/`.aw-clean` + full `composedPath()` walk; guarded headless `!doc` and nullish/array `opts` (`safeOpts`) & isolated hooks/teardown.

## Verification

- `./node_modules/.bin/biome check apps/web/src/craft-sonic-cone/ apps/web/src/craft-slipstream/ apps/web/src/craft-boost-gates/`: **12 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `./node_modules/.bin/tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `pnpm --filter @arcward/web exec vitest run --project node src/craft-sonic-cone/ src/craft-slipstream/ src/craft-boost-gates/ src/skeleton/bundle-diet.test.ts`: **5/5 files, 16/16 PASS (`951 ms`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,186` modules, `1.22 s`)**

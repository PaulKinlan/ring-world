# 2026-12-10 — Perf Profiler, Overview Plants & Worldgen Notable Features Trio Hardening (Milestone PR #150)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Branch:** `antigravity/feat-profiler-plants-notable-milestone-150`
- **Scope:** `apps/web/src/perf-profiler/{model,boot,perf-profiler.test}.ts`, `apps/web/src/overview-plants/{tinter,tinter.test}.ts`, `apps/web/src/worldgen-notable-features/{layout,boot,worldgen-notable-features.test}.ts`

## What Was Fixed & Hardened

1. **`apps/web/src/perf-profiler/{model,boot}.ts`:**
   - Exported `MAX_PERF_GPU_PASSES = 64` and `MAX_PERF_PASS_NAME_CHARS = 64`; enforced `Object.hasOwn` (`ownProp`) + `!Array.isArray` + pass-map cap in `recordObsRecord`; normalized `-0 -> 0` in `round2`; guarded nullish/array `meta` in `snapshot()`; guarded non-array/non-finite inputs in `buildSparklinePoints` (fixing `NaN` leaking into SVG `points`).
   - Exported `PERF_PROFILER_CSS` completing all 5 Clean View selectors + responsive `width: min(288px, calc(100dvw - 16px))` + `@media (max-width: 680px)` `min-height: 36px` touch targets before `forced-colors` (`forced-color-adjust: auto`, zero `!important`).
   - Upgraded module-global `styleRefCount` to per-document `WeakMap<Document, number>` ref-counting; added headless `!doc` dormant fallback + `safeOpts` (`0` raw `opts.` leaks); added `visibilitychange` rAF pause/resume (fixing 60 Hz idle CPU burn in hidden tabs and resetting `lastFrameMs = -1` on hide); wrapped `copyText` in `Promise.resolve().then(...)` to isolate sync throws; isolated `hub.{addSink,removeSink}`, listeners, and `stop()` teardown.
2. **`apps/web/src/overview-plants/tinter.ts`:**
   - Hardened `isOverviewPlantsControlMessage` to reject arrays and require `Object.hasOwn` on `__arcwardOverviewPlants` and `enabled`; rejected array `band` in `isValidOverviewBand` and array `opts` in `createOverviewPlantsTinter`; isolated `scope.addEventListener` in `try/catch`.
3. **`apps/web/src/worldgen-notable-features/{layout,boot}.ts` + brand-new `worldgen-notable-features.test.ts`:**
   - Normalized `-0 -> 0` in `clampFeatureLabelPos` & `computeBadgeRect`.
   - Exported prototype-safe `notableFeatureKindColor(kind)` (`Object.hasOwn(KIND_COLORS, kind)`, fixing `'toString'`/`'constructor'` prototype leak) and overflow-safe `wrapNotableFeatureAbsS(pos, circM)` & `safeNotableFeatureDeltaS(from, to, circM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `s = 1e308`, replacing raw `deltaPosS`).
   - Replaced bare global `requestAnimationFrame`/`cancelAnimationFrame` with guarded `win`/`globalThis` lookups + added `visibilitychange` rAF pause/resume (fixing 60 Hz idle CPU burn); guarded `devicePixelRatio`/rect/`feat.score`/nullish-or-array `spec`/`overlay`/`pose`; isolated `getContext`/`ringContext`/`readLiveView`/`queryNear`/`obs.error` and idempotent `dispose()`.
   - Closed unit-test gap with brand-new `apps/web/src/worldgen-notable-features/worldgen-notable-features.test.ts`.

## Verification
- `./node_modules/.bin/biome check apps/web/src/{perf-profiler,overview-plants,worldgen-notable-features}/`: **8 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/perf-profiler/ src/overview-plants/ src/worldgen-notable-features/ src/skeleton/bundle-diet.test.ts`): **4/4 files, 15/15 PASS (`1.33 s`; `overview-plants 1024x16 great-ring: coldPrep+tint=16.56 ms < 40 ms, warmTint=0.40 ms < 5 ms`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,186` modules, `1.33 s`)**

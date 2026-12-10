# 2026-12-10 — World & Gameplay Feature Flags Lifecycle & Port Safety Hardening

**Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
**Branch:** `antigravity/fix-web-world-gameplay-flags-lifecycle-safety`

## Summary
Hardened the 8 core M3/M5 world & gameplay feature flags in `apps/web/src/flags/`:
- `building.ts`
- `digging.ts`
- `gear.ts`
- `survival.ts`
- `fauna.ts`
- `ecology.ts`
- `weather.ts`
- `physical-artifacts.ts`

(Strictly disjoint from `audio-*.ts` and `sound-mixer.ts` owned by `#4524`.)

## Bugs Fixed
1. **Nullish / array `boot` and `app` crashes:** added `isPlainRecord` guards in `configure(boot)` and `apply(app)` across all 8 flags so nullish, array, or non-object inputs exit cleanly (`undefined`) instead of throwing `TypeError`.
2. **`MessageChannel` & worker failure safety:** wrapped `new MessageChannel()` in `try/catch`, validated `typeof boot.workers === 'function'` before calling, and verified `worker && typeof worker.postMessage === 'function'` before transferring `port2` (closing `port2` quietly when missing or throwing). Also guarded throwing `location` getters in `physical-artifacts.ts`.
3. **Leaked `pendingPorts` on aborted `apply(app)`:** in `building.ts`, `digging.ts`, `fauna.ts`, and `ecology.ts`, an early `if (!app.spec) return undefined;` previously ran before `pendingPorts.shift()`, leaving unclaimed ports stuck in the FIFO queue for later boots. All 7 port-bearing flags now shift & claim the pending entry first and close both `port1` and untransferred `port2` when `apply()` exits early.
4. **Unhandled promise rejections & leaked `renderPort` on synchronous attach throws:** wrapped every lazy dynamic-import attach call (`attachBuildingBridge`, `attachDiggingBridge`, `startGearBridge`, `attachSurvivalBridge`, `attachFaunaExperience`, `attachEcologyHud`, `attachWeatherHud`, `attachPhysicalArtifacts`, `attachPhysicalArtifactsRenderSync`) in `try/catch`, closing `renderPort` on failure and cleanly tearing down controllers if `stopped` flipped synchronously during attach.
5. **Idempotent, error-isolated teardown:** guarded both `configure()` and `apply()` cleanup closures against double-calls (`cleaned` flag) and wrapped every `controller.stop()` / `renderController.stop()` in `try/catch` (closing `renderPort` on error and isolating `controller.stop()` from `renderController.stop()` in `physical-artifacts.ts`).

## Verification
- `./node_modules/.bin/biome check` on all 9 touched files in `apps/web/src/flags/`: 0 issues.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors.
- `node tools/check/src/cli.ts`: 17/17 PASS.
- `@arcward/web` Node Vitest (`src/flags/world-gameplay-flags-safety.test.ts`, `src/flags/{building,ecology,fauna,physical-artifacts,survival,weather}.test.ts`, `src/gear/gear.test.ts`, `src/skeleton/bundle-diet.test.ts`): all PASS (bundle diet preserved with zero new static imports).
- `./node_modules/.bin/vite build apps/web`: PASS.

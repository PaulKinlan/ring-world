# 2026-12-10 — Web Bench & Core Integration APIs Hardening (PR #153)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Branch:** `antigravity/feat-web-bench-integration-hardening`
- **Scope:** `apps/web/src/bench/{collect,scenes,settle,bench.test,settle.test}.ts`, `apps/web/src/integration/{detmath-seed,explore-api,quality-api,touch-api,detmath-seed.test,explore-api.test}.ts`

## What Was Fixed & Hardened

1. **`apps/web/src/bench/{collect,scenes,settle}.ts`:**
   - Fixed prototype-chain lookup leak in `resolveBenchScene` (`Object.hasOwn(BUILTIN_BENCH_SCENES, name)`, fixing `resolveBenchScene('toString')` crash); capped `benchDuration` at `MAX_BENCH_DURATION_S = 3_600`; guarded `scaleKeyframes` against non-array/non-finite inputs and `-0 -> 0`.
   - Hardened `isSoftwareAdapterInfo` & `BenchCollector` against nullish/array `adapter`/`records`/`r`, enforced `Object.hasOwn` (`ownProp`) on event detail payloads, capped errors at `MAX_BENCH_ERRORS = 512`, normalized `-0 -> 0` in `round3`, and isolated `histListeners` callbacks.
   - Hardened `createShotSettleTracker` with `safeOpts` (`0` raw `opts.` leaks), non-array/nullish/non-finite `r.v` guards in `ingest()` (preventing `NaN` from poisoning `totalUploaded`), finite `evaluateTimeout` guards, and defensive `[...errors]` copy in `snapshot()`.
2. **`apps/web/src/integration/{detmath-seed,explore-api,quality-api,touch-api}.ts`:**
   - Hardened `isDetmathSeedMessage` with `!Array.isArray` and `Object.hasOwn`; bounded `bootstrapSeededWorker` pre-init queue at `MAX_SEED_BUFFERED_MESSAGES = 256` (closing evicted `MessagePort`s cleanly) and isolated teardown `removeEventListener`.
   - Hardened `explore-api.ts` (`totalRingSectors` array `spec` guard, `writePose` nullish/array `out` guard, isolated `readLiveView`, `sim.send`, and `mounted.update`).
   - Hardened `quality-api.ts` & `touch-api.ts` with nullish `app` guards and full `try/catch` isolation across `setQuality`, `isLooking`, `setVirtualAction`, `onLookingChange`, `onTouchStick`, and aiming callbacks.

## Verification
- `./node_modules/.bin/biome check` (`11` touched files): **11 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/bench/{bench,settle}.test.ts`, `src/integration/{detmath-seed,explore-api,quality-api,touch-api}.test.ts`, `src/skeleton/bundle-diet.test.ts`): **7/7 files, 35/35 PASS (`1.06 s`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,186` modules, `1.40 s`)**

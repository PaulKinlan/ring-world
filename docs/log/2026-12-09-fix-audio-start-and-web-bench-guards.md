# 2026-12-09 — Harden `@arcward/audio` (`start`, `wind-params`, `stings`) & `@arcward/web` (`bench`, `overview-plants`) guards

Agent: Antigravity (`render-taa`, `hydrogen-l-tf-high`)
Branch: `antigravity/fix-audio-start-and-web-bench-guards` (from `origin/main@002ef0ed`, Refs `#1644`)

## Scope & Changes

Defensively hardened `packages/audio/src/{start.ts,wind-params.ts,stings/*}` and `apps/web/src/{bench,overview-plants}/` without editing `index.ts`, `public.ts`, `packages/audio/src/start.browser.test.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`:

- `packages/audio/src/start.ts`:
  - Wrapped `playbackStats` property read in `try/catch`; rejected non-object/array `opts` (`startAudio`).
  - Guarded `workletNode.port.onmessage` against non-object/non-numeric-`id` payloads and gated the underrun `setInterval` callback with `if (!stopped && !failed)`.
- `packages/audio/src/wind-params.ts`:
  - Hardened `readMotion` against arrays, non-`Int32Array`/`Float64Array` views, and short `i32` buffers, and normalized `-0` height to `+0`.
- `packages/audio/src/stings/{types.ts,voice.ts,player.ts}`:
  - `sanitizeStingParams`: guarded nullish/array `patch` and `out`; added `default: return null` to `formatStingCaption`.
  - `StingVoice`: guarded `trigger(..., opts)` and `renderStingToBuffers(..., opts)` against nullish/array options, and `render(outL, outR, ...)` against missing/non-typed buffers.
  - `createStingPlayer`: guarded `opts` and `play(..., triggerOpts)` against nullish/array objects.
- `apps/web/src/bench/{collect.ts,scenes.ts,harness.ts,settle.ts,entry.ts,phone/{summary.ts,locks.ts,run.ts,entry.ts,view.ts}}`:
  - `collect.ts`: guarded nullish `isSoftwareAdapterInfo`, `recordAdapter`, non-callable `onHistFlush`, `write` array/record shapes, and non-finite `summary` meta numbers.
  - `scenes.ts`: used `Object.hasOwn(BUILTIN_BENCH_SCENES, name)` to block prototype-key lookups (`__proto__`, `toString`), and guarded `scaleKeyframes` / `resolveBenchScene` inputs.
  - `harness.ts` & `entry.ts`: guarded `opts`, idempotent `cleanup()`, non-string `search`, malformed `?address=` URLs (`try/catch`), and `?settleMs=0` (`||` no longer swallows `0`).
  - `settle.ts`: guarded `createShotSettleTracker` `opts`/`setAdapter`/`ingest` array & non-finite `r.v` records, plus non-finite `evaluateTimeout` timestamps.
  - `phone/*`: guarded `shareOver`, `windowsInRun`, `summariseIntervals`, `buildPhoneReport`, `honestFps`, `acquirePhoneLocks` (`NaN` `timeoutMs` / non-callable lock APIs), idempotent `attachPhoneProbe.stop()`, safe `canvasNow`, malformed `phoneAddress`, and non-finite `showRunning` durations (`0` `innerHTML`).
- `apps/web/src/overview-plants/tinter.ts`:
  - Rejected arrays in `isOverviewPlantsControlMessage` and `isValidOverviewBand`.
- Added regression tests (`0` raw `performance.now()`) in `packages/audio/src/{start,wind-params,stings/stings}.test.ts`, `apps/web/src/bench/{bench,settle,phone/summary,phone/locks}.test.ts`, and `apps/web/src/overview-plants/tinter.test.ts`.

## Verification

- `biome check` across all `24` edited source/test files: passed (`0` fixes/errors).
- `pnpm --filter @arcward/audio typecheck` (`tsc --noEmit -p tsconfig.json`): passed.
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`): passed.
- `pnpm --filter @arcward/audio exec vitest run src/start.test.ts src/wind-params.test.ts src/stings --project node`: `4/4` files (`27/27` tests) passed.
  - Note: an unfiltered `@arcward/audio` Node run hit a pre-existing failure on `origin/main` in untouched `packages/audio/src/workbench.test.ts:48` (where `#2101` added `packages/audio/src/core/public.ts` so `engineDirs` contains `'core'`). `33/34` other files (`218/219` tests) passed.
- `pnpm --filter @arcward/web exec vitest run --project node`: `127/127` files (`623/623` tests) passed.
- `pnpm --filter @arcward/web build`: built cleanly in `2.64s`.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`.

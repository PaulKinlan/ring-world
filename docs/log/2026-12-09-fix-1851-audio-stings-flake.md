# Session Log — 2026-12-09 — Fix `audio-stings.test.ts` Heavy-Load Timing Flake (`#1851`)

**Tool / Model:** `antigravity` (`gemini-flash-next`)
**Branch:** `antigravity/fix-1851-audio-stings-flake`
**Issues:** Closes #1851

## Root Cause

`apps/web/src/flags/audio-stings.test.ts` ran `vi.useFakeTimers()` before `flag.apply(app)` dynamically imported `@arcward/audio`, `@arcward/light`, and `@arcward/worldgen`. Under heavy 99-file parallel Vitest load:

1. Cold ESM transformation/resolution of `@arcward/worldgen` exceeded `vi.waitFor`'s default `1,000 ms` timeout while fake timers prevented `vi.waitFor` / `setTimeout` from advancing smoothly, failing test 1 at `:146`.
2. Neither test registered `dispose?.()` inside `afterEach`, so when test 1 failed early, its pending `lazyModules` / `setInterval` leaked into test 2 and dispatched a duplicate `AUDIO_CAPTIONS_CUE_EVENT` onto test 2's stubbed `globalThis.document` (`expected length 1, got 2` at `:226`).

## Summary of Fix

- Pre-warmed `import('@arcward/audio')`, `import('@arcward/light')`, and `import('@arcward/worldgen')` once in `beforeAll` so module transforms are cached before `vi.useFakeTimers()` runs.
- Added `settleFlagImports()` to drain nested `Promise.all` / lazy import microtasks before advancing fake timers, and bumped `vi.waitFor` timeout to `5_000 ms` under parallel CI load.
- Registered all active `dispose` callbacks in `afterEach` cleanup before `vi.useRealTimers()` and `vi.unstubAllGlobals()`, preventing any cross-test interval or listener leaks.

## Verification (off-GPU / Node + Vite build)

- `pnpm biome check --write apps/web/src/flags/audio-stings.test.ts`: `Checked 1 file in 90ms`, `0` errors.
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `for i in $(seq 1 20); do pnpm --filter @arcward/web exec vitest run --project node src/flags/audio-stings.test.ts; done`: **`20/20 PASSED`** (`0/20` flakes).
- `pnpm --filter @arcward/web exec vitest run --project node`: **`99 passed (99)`, `443 passed (443)` (`11.41s`)** PASS.
- `pnpm --filter @arcward/web build`: PASS (`✓ built in 731ms`).

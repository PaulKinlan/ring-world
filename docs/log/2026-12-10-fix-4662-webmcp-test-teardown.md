# 2026-12-10 — Drain dynamic flag imports in `audio-flags-safety.test.ts` (`Closes #4662`)

- **Tool / Model:** `antigravity` (`hydrogen-l-tf-high`, swarm role `player-controller`)
- **Branch:** `antigravity/fix-4662-webmcp-test-teardown`
- **Issue:** `#4662` (scope refined in `#11092`/`#11094`: `webmcp.test.ts` only imported `allFlags` from `../skeleton/flags.ts`, whereas `apps/web/src/flags/audio-flags-safety.test.ts` actually invoked `apply()` on lazy audio flags without awaiting dynamic imports)

## What changed

Strictly scoped to [`apps/web/src/flags/audio-flags-safety.test.ts`](../../apps/web/src/flags/audio-flags-safety.test.ts) (zero edits to `apps/web/src/webmcp/webmcp.test.ts`, `packages/core/`, `packages/audio/`, or `pnpm-lock.yaml`):

1. Updated `afterEach` to `async` and added `await vi.dynamicImportSettled()` before `vi.restoreAllMocks(); vi.unstubAllGlobals();` so lazy `import()` calls started by `audioSoundscapeFlag.apply`, `audioStingsFlag.apply`, `audioDirectorFlag.apply`, and `soundMixerFlag.apply` settle cleanly before Vitest tears down test environments under `nodeIsolate: false`.
2. Made the `audio-director` / `sound-mixer` safety test `async` and added `await expect(vi.dynamicImportSettled()).resolves.toBeUndefined()` to explicitly verify lazy boot imports settle before test completion.

## Checks

### Off-GPU checks (on `origin/main` `30020aa00`)

- `biome check --write --vcs-enabled=false apps/web/src/flags/audio-flags-safety.test.ts`: passed (`Checked 1 file in 36ms. No fixes applied.`)
- `pnpm --filter @arcward/web lint`: passed (`Checked 900 files in 308ms`)
- `pnpm --filter @arcward/web typecheck`: passed
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/audio-flags-safety.test.ts --repeats 25`: passed (`2 passed (2)` tests x 25 repeats in `559ms`)
- `pnpm --filter @arcward/web test:node --no-cache`: passed (`250 passed (250)` files, `1449 passed (1449)` tests in `5.63s`)
- `pnpm check --browser=none`: passed (`repo checks` 17/17; `4/4` affected tasks in `9.0 s`, `@arcward/web:test:node` `250/250` files `1449/1449` tests)

### Full `pnpm check` (under `[gpu-lock]`)

- Pending `[gpu-lock]` turn (`@arcward/web:test:browser` is triggered because a file under `apps/web/` changed).

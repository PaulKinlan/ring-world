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

### Full `pnpm check` (under `[gpu-lock]` on `origin/main` `d3fb9b0ec`)

- Merged latest `origin/main` (`d3fb9b0ec` at `34b3dc4c1`) and ran `pnpm install --frozen-lockfile --prefer-offline`.
- Uncached `pnpm check` on `34b3dc4c1` (exact code + `d3fb9b0ec` merge): `pnpm check passed on 34b3dc4c1 in 45 s` (`repo checks` `17/17`; `4/4` affected tasks in `8.74 s`: `@arcward/web:test:node` `253/253` files `1463/1463` tests, `@arcward/web:build`; `@arcward/web:test:browser` in `30.79 s`: `chromium-isolated` `91/91` files `240/240` tests, `vitest.copy.config.ts` `22 passed | 1 skipped (23)` files `72 passed | 2 skipped (74)` tests [`skeleton-shared.browser.test.ts` pre-existing skip when `!crossOriginIsolated`]).
- Re-ran cached `pnpm check` on the final commit (after recording these results) to bind `.git/arcward-check-receipt.json` to the final pushed SHA.

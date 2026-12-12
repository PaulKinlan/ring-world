# Fix: `worklet-dist.test.ts` Production Build Contention & Rule 9 Timeout (#5473)

- **Date:** 2026-12-12
- **Issue:** `#5473`
- **Branch:** `antigravity/fix-5473-worklet-dist-timeout`

## Root Cause

`apps/web/dev/worklet-dist.test.ts` runs a full production Vite build (`apps/web/vite.config.ts`) inside a Vitest Node test with a tight `60_000 ms` timeout. During concurrent `pnpm check` runs (when Turbo runs `build`, `typecheck`, `lint`, and 368+ Node tests simultaneously):
1. Running `vite.config.ts` directly also invoked `arcward-surfaces` and `arcward-models` `closeBundle()` hooks, synchronously copying `~136 MB` (`105` surface textures + `150` GLBs) into `tmpdir()` and then deleting them — pure disk I/O contention unrelated to AudioWorklet JS bundling (both plugins have dedicated tests in `dev/surfaces.test.ts` and `dev/models.test.ts`).
2. Under heavy shared-machine CPU/I/O contention, the full production build reached `66.8 s` and tripped the `60 s` assertion timeout.

## Changes

- **`apps/web/dev/worklet-dist.test.ts`:**
  - Resolves the real production build config from `apps/web/vite.config.ts` (`command: 'build'`, `mode: 'production'`), verifies `worker.format === 'es'` and `arcward-service-worker` remain active, and strips only the static binary-copy plugins (`arcward-surfaces`, `arcward-models`) so JS/worklet/SW production bundling and every bundle assertion (`tsFiles`, `workletJsFiles` count `34..37`, `workletsMissingRegister`, `videoMp2tBundles`, `workletsWithExternalImports`) remain 100% unchanged.
  - Applies `AGENTS.md` Rule 9: documents the `18 s` real production-build budget (`PRODUCTION_BUILD_BUDGET_MS = 18_000`), sets the integration-test deadline to `10x` (`180_000 ms`), and logs measured `Date.now()` build + total elapsed milliseconds.

## Verification

- Standalone `pnpm --filter @arcward/web exec vitest run --project node dev/worklet-dist.test.ts`: passed (`build=3817ms`, `total=3911ms`, `worklets=34`, `jsAssets=996`).
- `pnpm --filter @arcward/web run typecheck` and `biome check dev/worklet-dist.test.ts`: passed cleanly.
- Full `CI=true pnpm check` run on latest commit with latest `origin/main` merged (recorded on PR).

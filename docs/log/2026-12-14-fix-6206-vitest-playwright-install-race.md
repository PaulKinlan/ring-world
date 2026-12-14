# 2026-12-14 Fix `#6206` — Standalone Vitest / Package Runs vs Parallel GVS Install

**Author:** `[antigravity player-controller]`
**Issue:** `#6206` (`bug`, `size-S`, `found`)
**Branch:** `antigravity/fix-6206-vitest-playwright-install-race`

## Root Cause

`tools/check/src/run-check.ts` acquired `withGvsStoreAccess('read', ...)` (`gvs-reader-<token>-0.lock` in `ARCWARD_CHECK_SLOT_DIR`) during `pnpm check`, and `.pnpmfile.cjs` / `tools/check/src/gvs-install.ts` waited on `gvs-reader-*` before running shared `pnpm install`. Two standalone test entry points bypassed that read lease:

1. Direct Vitest browser runs such as `pnpm --filter @arcward/web exec vitest run src/shared-edits/player-tools.browser.test.ts` invoked `resilientPlaywright()` in `@arcward/testkit`, which dynamically ran `import('playwright')` without registering a `gvs-reader-*` lease in `ARCWARD_CHECK_SLOT_DIR` (`os.tmpdir()/arcward-check-slots`) or retrying transient mid-relink `MODULE_NOT_FOUND` / `ENOENT` misses.
2. Standalone `pnpm test`, `pnpm test:node`, `pnpm test:browser`, `pnpm build`, and `pnpm golden:update` invocations entered `tools/check/src/pkg-run.ts` -> `tools/check/src/dag/runner.ts` (`runDag`) without acquiring `withGvsStoreAccess('read', ...)`, and `tools/check/src/gvs-install.ts` lacked a read-locked wrapper mode for arbitrary commands.

## Changes

1. **`packages/testkit` (Layer 0, zero root or lockfile edits):**
   - `packages/testkit/src/gvs-reader.ts` (`268` LOC): added `defaultGvsSlotDir` (matching `ARCWARD_CHECK_SLOT_DIR ?? join(tmpdir(), 'arcward-check-slots')`), `acquireGvsReaderLease` (`gvs-install-gate` + `gvs-reader-<token>-0.lock`, respecting `ARCWARD_GVS_LOCK=0` and `ARCWARD_GVS_READER_HELD=1`), `acquireProcessGvsReader` (process-wide ref-counted lease across concurrent Vitest browser projects), `isTransientGvsPlaywrightError`, and `importPlaywrightWithRetry` (up to 6 bounded retry attempts on transient GVS `playwright` / `links/` module-load misses).
   - `packages/testkit/src/browser-slots.ts` (`572` LOC): extracted `acquireRefCountedSlot` (`RefCountedSlotEntry`) shared by both `acquireProcessBrowserSlot` and `acquireProcessGvsReader`.
   - `packages/testkit/src/provider.ts` (`731 <= 762` LOC): wired `acquireProcessGvsReader` (acquired prior to browser slot reservation and held until `ResilientPlaywrightProvider.close()` / `SharedBrowserServer.close()`) and `importPlaywrightWithRetry` into `resilientPlaywright` and `startSharedBrowserServer`; added optional `gvsSlotOptions?: GvsReaderLeaseOptions`.
   - `packages/testkit/src/index.ts`: exported the new `gvs-reader` and `acquireRefCountedSlot` APIs cleanly in Biome sort order.
   - `packages/testkit/src/gvs-reader.test.ts`: added 6 deterministic unit tests covering lock gating, concurrent readers, process-wide ref counting, retryable vs deterministic Playwright load errors, and `resilientPlaywright` slot ordering.

2. **`tools/check` & docs (`0` infrastructure / `package.json` / `pnpm-lock.yaml` changes):**
   - `tools/check/src/dag/runner.ts` (`489` LOC): extracted `runDagCli` wrapping standalone CLI execution in `withGvsStoreAccess('read', ...)` and propagating `ARCWARD_GVS_READER_HELD=1` into child scripts (`pnpm test*`, `pnpm build`, `pnpm golden:update`).
   - `tools/check/src/pkg-run.ts` (`17` LOC): preserved flag arguments (e.g. `--affected`) instead of rewriting them into `--filter=@arcward/--...`.
   - `tools/check/src/gvs-read.ts` (`106` LOC) & `tools/check/src/gvs-install.ts` (`565` LOC): added `--read -- <command...>` wrapper mode (`buildSafeReadPlan`, `runSafeGvsRead`) sharing shell-free tracked execution and signal handling (`spawnChildCommand`, `withSignalAbort`).
   - `tools/check/src/gvs-install.test.ts` & `tools/check/src/dag/dag.test.ts`: added `--read` writer-exclusion tests (`runSafeGvsRead`) and `runDagCli` reader-lease / env-propagation tests.
   - `docs/ops/worktree-install.md` & `tools/check/AGENTS.md`: documented standalone `dag/runner.ts`, `resilientPlaywright`, and `gvs-install.ts --read -- <cmd...>` coordination.

## Verification (Stage 1 Off-GPU, Zero Chromium Launched)

- **Formatting (`biome check --write packages/testkit/src tools/check/src`):** passed cleanly (`112` files checked, `0` fixes remaining on re-run).
- **Typecheck (`tsc --noEmit`):**
  - `@arcward/testkit`: passed (`0` errors).
  - `@arcward/tool-check`: passed (`0` errors).
- **Targeted & package Node tests (`0` Chromium launched):**
  - `pnpm --filter @arcward/testkit exec vitest run --project node`: `9/9` files, `57/57` tests passed (`gvs-reader.test.ts` `6/6`, `provider.test.ts` `14/14`, `browser-slots.test.ts` `10/10`).
  - `pnpm --filter @arcward/tool-check exec vitest run`: `29/29` files, `225/225` tests passed (`gvs-install.test.ts` `8/8`, `dag/dag.test.ts` `10/10`, `cli.test.ts` `runAll` ratchets `3/3` incl. `max-loc`, `dead-code`, `exports`, `no-model-names`).
- **Stage 1 strict off-GPU `pnpm check`:** executed on the final commit SHA with `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` (`0` Chromium launched); exact-head receipt recorded on the PR.

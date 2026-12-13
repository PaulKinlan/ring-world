---
id: build-worktree-cache-relief
title: "Shared bounded Vitest/Vite host cache, automatic 512 MB LRU eviction, pnpm clean:caches CLI, and ephemeral collector test state"
milestone: M4
wave: 41
package: packages/testkit
owns:
  - packages/testkit/src/cache-dir.ts
  - packages/testkit/src/cache-dir.test.ts
  - packages/testkit/src/browser.ts
  - packages/testkit/src/index.ts
  - packages/testkit/src/index.test.ts
  - apps/collector/vitest.config.ts
  - packages/core/vitest.config.ts
  - packages/capabilities/vitest.config.ts
  - packages/perfkit/vitest.config.ts
  - tools/bench/vitest.config.ts
  - tools/check/vitest.config.ts
  - tools/logs/vitest.config.ts
  - tools/models/vitest.config.ts
  - tools/new-package/vitest.config.ts
  - tools/trace/vitest.config.ts
  - tools/check/src/cache-cleanup.ts
  - tools/check/src/cache-cleanup.test.ts
  - tools/check/src/run-check.ts
  - apps/collector/src/test/worker.ts
  - apps/collector/src/test/global-setup.ts
  - apps/collector/src/test/d1-template.ts
  - apps/collector/src/test/d1-template.test.ts
  - package.json
depends_on: []
critical_path: true
size: M
design: [73-lean-zero-dep-build-and-worktree-architecture.md, 09-parallel-development.md]
---

## Goal

Eliminate per-worktree `node_modules/.vitest-cache` (`~2.8 GiB` / `~96k` files per worktree under `vitest@5.1.1`'s default `fsModuleCache: true`), per-worktree `node_modules/.vite-vitest-{isolated,copy}` caches, and leaked `apps/collector/.wrangler/state/v3` test state in a single code-only PR with **zero `pnpm-lock.yaml` edits**, tracked in `#5691` (Wave 41 Tier 1A, decision `docs/decisions/2026-12-13-lean-zero-dep-build-and-worktree-architecture.md`).

## Consumes

- `packages/testkit/src/browser.ts` (`nodeTest`, `browserTest`, `NodeTestOptions`, `BrowserTestOptions`) and `packages/testkit/src/browser-slots.ts` (`isCiEnv`)
- `tools/check/src/run-check.ts` (current `639/700` LOC god-file cap; keep additions to a few wiring lines)
- `apps/collector/src/test/{worker.ts,global-setup.ts,d1-template.ts}`
- `docs/design/73-lean-zero-dep-build-and-worktree-architecture.md` (§1, §3.1)

## Produces

- `packages/testkit/src/cache-dir.ts` (`<= 600` LOC):
  - `ARCWARD_CACHE_DIR_ENV = 'ARCWARD_CACHE_DIR'`
  - `ARCWARD_EPHEMERAL_CACHE_ENV = 'ARCWARD_EPHEMERAL_CACHE'`
  - `ARCWARD_VITEST_FS_CACHE_ENV = 'ARCWARD_VITEST_FS_CACHE'`
  - `resolveArcwardCacheRoot(env?: NodeJS.ProcessEnv): string`: resolves a validated host-shared cache root (`ARCWARD_CACHE_DIR` -> `$XDG_CACHE_HOME/arcward` -> `~/.cache/arcward` -> `os.tmpdir()/arcward-cache-<uid>`), rejecting control characters and `..` traversal segments cleanly with safe fallback.
  - `resolveVitestCacheConfig(opts: { pkgKey: string; isolated?: boolean; explicitViteCacheDir?: string; env?: NodeJS.ProcessEnv }): { fsModuleCache: boolean; fsModuleCachePath?: string; viteCacheDir: string }`: returns `fsModuleCache: false` when `ARCWARD_EPHEMERAL_CACHE=1`, `ARCWARD_VITEST_FS_CACHE=0`, or `CI=true`; otherwise routes `fsModuleCachePath` to `<cacheRoot>/vitest-fs/<pkgKey>` and Vite `cacheDir` to `<cacheRoot>/vite/<pkgKey>-<isolated|copy>` (unless `explicitViteCacheDir` is supplied).
- `packages/testkit/src/browser.ts` & `packages/testkit/src/index.ts`:
  - Exports the new cache helpers and wires `resolveVitestCacheConfig()` into both `nodeTest()` and `browserTest()` (automatically covering all 20 `@arcward/testkit`-backed `vitest*.config.ts` files).
- 10 standalone `vitest.config.ts` configs (`apps/collector`, `packages/core`, `packages/capabilities`, `packages/perfkit`, `tools/{bench,check,logs,models,new-package,trace}`):
  - Explicitly set `fsModuleCache: false` by default (opt-in via `ARCWARD_VITEST_FS_CACHE=1` pointing outside `node_modules/`) without violating Layer 0 boundaries (`packages/core` MUST NOT import `@arcward/testkit`).
- `tools/check/src/cache-cleanup.ts` (`<= 600` LOC) + `"clean:caches": "node tools/check/src/cache-cleanup.ts"` in root `package.json` `scripts` (scripts-only edit; **zero `dependencies`/`devDependencies`/`pnpm.overrides`/`pnpm-lock.yaml` changes**):
  - `DEFAULT_VITEST_CACHE_MAX_BYTES = 512 * 1024 * 1024` (`512 MiB`).
  - `evictCacheLru(opts: { rootDir: string; maxBytes?: number; dryRun?: boolean }): EvictResult`: scans files/buckets by mtime/atime ascending and removes oldest entries until total bytes `<= maxBytes`, tolerating concurrent `ENOENT`/`EBUSY` races.
  - `cleanWorkspaceCaches(repoRoot: string, opts?: CleanCachesOptions): CleanCachesSummary`: runs bounded `<= 512 MB` LRU eviction over `<cacheRoot>/{vitest-fs,vite}`, removes stray `<repoRoot>/node_modules/.vitest-cache` and `node_modules/.vite-vitest-*`, and (with `--all`) prunes `.turbo/cache`, `apps/web/node_modules/.cache/arcward-wb`, and stale `os.tmpdir()/arcward-collector-*` dirs older than 1 hour.
  - Wired into `tools/check/src/run-check.ts` so every `pnpm check` enforces the `<= 512 MB` host cache ceiling automatically.
- `apps/collector/src/test/{worker.ts,global-setup.ts,d1-template.ts}`:
  - Registers idempotent `SIGINT` / `SIGTERM` / `exit` cleanup hooks for all ephemeral `os.tmpdir()` `arcward-collector-*` and `arcward-collector-d1-*` state directories created during tests, and asserts zero files are written to `apps/collector/.wrangler/state`.

## Steps

1. Write unit tests first in `packages/testkit/src/cache-dir.test.ts` verifying `ARCWARD_CACHE_DIR` validation (control chars, `..`, relative paths rejected), `$XDG_CACHE_HOME` fallback, `ARCWARD_EPHEMERAL_CACHE=1` / `ARCWARD_VITEST_FS_CACHE=0` / `CI=true` disabling `fsModuleCache`, and Vite `cacheDir` separation for `isolated` vs `copy` modes.
2. Implement `packages/testkit/src/cache-dir.ts` and wire it into `nodeTest()` and `browserTest()` in `packages/testkit/src/browser.ts` and `packages/testkit/src/index.ts`. Update `packages/testkit/src/index.test.ts` to verify default cache dirs now live outside `node_modules/` while honoring explicit `opts.cacheDir`.
3. Update the 10 standalone `vitest.config.ts` files (`apps/collector`, `packages/{core,capabilities,perfkit}`, `tools/{bench,check,logs,models,new-package,trace}`) so none default to `node_modules/.vitest-cache` while keeping Layer 0 imports valid (`tools/check/src/layers.ts`).
4. Write unit tests first in `tools/check/src/cache-cleanup.test.ts` verifying LRU eviction ordering, exact `<= maxBytes` convergence, `--dry-run` non-mutation, concurrent missing-file resilience, and stray `node_modules/.vitest-cache` removal.
5. Implement `tools/check/src/cache-cleanup.ts`, add `"clean:caches"` to `package.json` `scripts`, and wire the fast `<= 512 MB` sweep into `tools/check/src/run-check.ts` (keeping `run-check.ts <= 700` LOC).
6. Harden `apps/collector/src/test/{worker.ts,global-setup.ts,d1-template.ts}` with process signal/exit temp cleanup and add a test in `apps/collector/src/test/d1-template.test.ts` verifying cleanup and zero writes to `apps/collector/.wrangler/state`.
7. Verify zero changes to `pnpm-lock.yaml`, run `pnpm --filter @arcward/testkit test:node`, `pnpm --filter @arcward/tool-check test:node`, `pnpm --filter @arcward/collector test:node`, `pnpm clean:caches --dry-run`, and `pnpm check --strict`. Record measured cache footprint before/after in `docs/log/YYYY-MM-DD-build-worktree-cache-relief.md`.

## Definition of done

- Running `pnpm check` or package Vitest suites creates **0 bytes** in `<worktree>/node_modules/.vitest-cache` and `<worktree>/node_modules/.vite-vitest-*`.
- Shared host cache automatically evicts oldest entries to stay `<= 512 MB` on every `pnpm check`, and `pnpm clean:caches` works cleanly with `--dry-run`, `--max-mb`, and `--all`.
- `apps/collector` tests leave zero files in `apps/collector/.wrangler/state` and clean up `os.tmpdir()/arcward-collector-*` on normal exit and termination signals.
- Zero edits to `pnpm-lock.yaml`, `pnpm-workspace.yaml`, or `packages/core/src/**`; `tools/check/src/run-check.ts <= 700` LOC; all new modules `<= 600` LOC; `pnpm check --strict` passes cleanly. (Pure build/test tooling — no visible change on the game page.)

## Out of scope

- `pnpm.overrides` for `workerd`/`miniflare`, `enableGlobalVirtualStore`, and `tools/trace/package.json` cleanup (`deps-dedupe-workerd-and-shared-store`, `#5692`).
- Removing `yaml` (`#5693`), `turbo` (`#5694`), or `@cloudflare/vite-plugin` (`#5695`).
- Tier 3 `node:test` or CDP browser runner RFC (Design 73 §6 — not approved yet).

---
id: deps-replace-turbo-native-dag-runner
title: "Replace turbo (-48 MB bin, eliminates 22 GiB .turbo/cache) with a zero-dep native topological DAG runner and bounded 1 GiB LRU hash cache"
milestone: M4
wave: 41
package: tools/check
owns:
  - workspace-tasks.json
  - turbo.json
  - apps/collector/turbo.json
  - apps/web/turbo.json
  - packages/detmath/turbo.json
  - packages/noise/turbo.json
  - packages/render/turbo.json
  - tools/bench/turbo.json
  - tools/models/turbo.json
  - tools/surfaces/turbo.json
  - tools/check/src/dag-runner.ts
  - tools/check/src/dag-runner.test.ts
  - tools/check/src/dag-cache.ts
  - tools/check/src/dag-cache.test.ts
  - tools/check/src/pkg-run.ts
  - tools/check/src/run-check.ts
  - tools/check/src/run-check.test.ts
  - tools/check/src/affected-tests.ts
  - tools/check/src/affected-tests.test.ts
  - tools/check/src/lockfile.ts
  - tools/check/src/pr-quality-guards.ts
  - tools/check/src/infra.test.ts
  - tools/bench/src/turbo-inputs.test.ts
  - apps/web/vitest.config.test.ts
  - package.json
  - pnpm-lock.yaml
depends_on: [build-worktree-cache-relief, deps-dedupe-workerd-and-shared-store]
critical_path: true
size: M
design: [73-lean-zero-dep-build-and-worktree-architecture.md, 09-parallel-development.md]
---

## Goal

Eliminate `turbo@2.11.12` (`~35–48 MB` native binary and unbounded `~22 GiB` `.turbo/cache` tarballing `227 MB` `apps/web/dist/**`) by replacing it with a ~250-line zero-dependency native topological DAG runner (`tools/check/src/dag-runner.ts`) backed by a bounded `<= 1 GiB` shared host LRU SHA-256 hash cache (`tools/check/src/dag-cache.ts`) that stores compact pass receipts/logs only and **never tarballs `dist/**`**, tracked in `#5694` (Wave 41 Tier 2B, dedicated `dependencies` PR per `AGENTS.md` Rule 5).

## Consumes

- `tools/check/src/workspace.ts` (`readWorkspace`, `Pkg`)
- `tools/check/src/cache-cleanup.ts` (`evictCacheLru`, host cache root resolution from `#5691`)
- `tools/check/src/{run-check.ts,pkg-run.ts,affected-tests.ts,lockfile.ts,pr-quality-guards.ts}`
- `tools/check/src/ratchets/bundle-budget.ts` (`didWebBuildSucceed` expects `@arcward/web:build:` stdout prefix and failure marker `@arcward/web#build`)
- Existing task input & env contracts in root `turbo.json` and the 8 package `turbo.json` overrides (`apps/{collector,web}`, `packages/{detmath,noise,render}`, `tools/{bench,models,surfaces}`)
- `docs/design/73-lean-zero-dep-build-and-worktree-architecture.md` (§1, §4.2)

## Produces

- `workspace-tasks.json` (replaces root `turbo.json` + the 8 per-package `turbo.json` files):
  - Declares default task rules (`typecheck`, `lint`, `test`, `test:node`, `test:browser`, `build`, `golden:update`, `dev`) plus per-package overrides preserving every input glob (including `$ROOT$/assets/surfaces/**`, `$ROOT$/assets/models/**`, `wasm/**`, `generate/**`, `visual/**`, `scripts/**`, `wrangler.preview-migrations.jsonc`, `*.config.test.ts`), explicit cross-package edges (`@arcward/web#build` before `@arcward/collector#build` and `@arcward/collector#test:browser`), and hashed env vars (`ARCWARD_CHROMIUM`, `ARCWARD_NODE_ONLY`, `ARCWARD_WEBGPU_SOFTWARE`, `VK_DRIVER_FILES`).
- `tools/check/src/dag-cache.ts` (`<= 600` LOC) + `tools/check/src/dag-cache.test.ts`:
  - Computes deterministic SHA-256 task keys from matched input files + upstream workspace package hashes + task `env` vars + Node major/minor version + `pnpm-lock.yaml` hash.
  - Stores **only** compact JSON receipts + bounded stdout/stderr logs (`~2–20 KB`) under `<ARCWARD_CACHE_DIR>/dag/` (overrideable via `ARCWARD_DAG_CACHE_DIR`, honoring legacy `ARCWARD_TURBO_CACHE_DIR`), **never tarballing `apps/web/dist/**` or any `dist/**` directory**.
  - For artifact-producing tasks (`outputs` such as `apps/web/dist`), validates a lightweight local output fingerprint (`index.html` existence + size/hash) before accepting a cache hit so a fresh worktree without `dist/` always runs `vite build`.
  - Automatically enforces a `<= 1 GiB` (`1024 * 1024 * 1024` bytes) LRU ceiling using `evictCacheLru`.
- `tools/check/src/dag-runner.ts` (`<= 600` LOC) + `tools/check/src/dag-runner.test.ts`:
  - Native topological scheduler supporting `run <tasks...>`, `--affected` (via `git diff` against `ARCWARD_SCM_BASE` / `TURBO_SCM_BASE` / `origin/main` + reverse-dependency closure + root config inputs), `--filter=<pkg>`, `--filter=!<pkg>`, `--concurrency=N`, `--continue`, `--output-logs=new-only`, `--cache-dir=<dir>`, and force-bypass via `ARCWARD_DAG_FORCE=1` (also honoring `TURBO_FORCE=1` / `TURBO_FORCE=true`).
  - Streams lines prefixed with `<pkg>:<task>: ` and reports failures as `<pkg>#<task>` so `parseFileTimes()` (`run-check.ts`) and `didWebBuildSucceed()` (`ratchets/bundle-budget.ts`) continue functioning seamlessly.
- Updated wiring & cleanup:
  - `package.json`: removes `"turbo": "2.11.12"` from `devDependencies`; updates `"build"` script to `"node tools/check/src/dag-runner.ts run build"`.
  - `tools/check/src/{pkg-run.ts,run-check.ts,affected-tests.ts}`: switches execution from `turbo` to `node tools/check/src/dag-runner.ts run ...` (keeping `run-check.ts <= 700` LOC).
  - `tools/check/src/lockfile.ts`: drops `['@turbo/darwin-arm64', '@turbo/linux-64']` from `REQUIRED_LINUX_OPTIONAL_PAIRS`.
  - `tools/check/src/pr-quality-guards.ts`: replaces `'turbo.json'` with `'workspace-tasks.json'` in `CODE_ROOT_FILES`.
  - Deletes root `turbo.json` and all 8 package `turbo.json` files; updates `tools/check/src/infra.test.ts`, `tools/bench/src/turbo-inputs.test.ts`, and `apps/web/vitest.config.test.ts` to assert all 8 false-cache-hit contracts against `workspace-tasks.json`.
  - Regenerates `pnpm-lock.yaml` cleanly (zero `turbo` or `@turbo/*` entries).

## Steps

1. Author `workspace-tasks.json` migrating 100% of root + 8 per-package `turbo.json` inputs, cross-package `dependsOn` edges, and `env` keys verbatim.
2. Write unit tests first in `tools/check/src/dag-cache.test.ts` and `tools/check/src/dag-runner.test.ts` verifying:
   - Topological ordering (`^transit`, explicit `@arcward/web#build` -> `@arcward/collector#build`), cycle detection, `--concurrency=N` bound, `--continue` error aggregation, `--filter=<pkg>` and `--filter=!<pkg>`, and `--affected` reverse-dependency expansion.
   - SHA-256 input hashing invalidation on source/env/upstream edits, zero `dist/**` tarballing, local output-presence validation for `apps/web/dist`, `ARCWARD_DAG_FORCE` / `TURBO_FORCE` bypass, and `<= 1 GiB` LRU eviction.
   - Exact `<pkg>:<task>: ` prefix compatibility with `parseFileTimes()` and `didWebBuildSucceed()`.
3. Implement `tools/check/src/dag-cache.ts` and `tools/check/src/dag-runner.ts` (each `<= 600` LOC, zero third-party deps).
4. Rewire `package.json`, `tools/check/src/{pkg-run.ts,run-check.ts,affected-tests.ts,lockfile.ts,pr-quality-guards.ts}` and delete all 9 `turbo.json` files.
5. Update `tools/check/src/{infra.test.ts,affected-tests.test.ts,run-check.test.ts}`, `tools/bench/src/turbo-inputs.test.ts`, and `apps/web/vitest.config.test.ts`.
6. Remove `"turbo": "2.11.12"` from `package.json`, run `pnpm install` to regenerate `pnpm-lock.yaml`, and confirm `turbo` and `@turbo/*` are completely gone while `checkLockfile` passes for all remaining Linux CI optional twins.
7. Run `pnpm build`, `pnpm test noise`, `pnpm check --strict`, and `ARCWARD_DAG_FORCE=1 pnpm check --browser=none` and record cold vs warm DAG run timings and cache disk size in `docs/log/YYYY-MM-DD-deps-replace-turbo-native-dag-runner.md`.

## Definition of done

- `turbo` and `@turbo/*` are completely absent from `package.json` and `pnpm-lock.yaml`; zero `.turbo/` directories are ever created by `pnpm check`, `pnpm build`, or `pnpm test`.
- Native DAG cache never tarballs `apps/web/dist/**` and automatically enforces the `<= 1 GiB` host LRU cap.
- All 8 false-cache-hit input/env contracts (including asset inputs, WASM inputs, collector cross-package build edge, and Chromium env hashing) remain enforced by unit tests.
- `tools/check/src/run-check.ts <= 700` LOC, all new files `<= 600` LOC, `pnpm build`, `pnpm test <pkg>`, and `pnpm check --strict` pass cleanly, and PR carries the `dependencies` label. (Build tooling change — no visible change on the game page.)

## Out of scope

- Removing `yaml` (`#5693`) or `@cloudflare/vite-plugin` (`#5695`).
- Replacing Vitest or Playwright (Tier 3 RFC only, Design 73 §6).

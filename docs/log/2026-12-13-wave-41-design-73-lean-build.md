# 2026-12-13 — Wave 41 Design 73: Lean Zero-Dep Build, Worktree Cache Relief & 3P Dependency Removal

- Agent: `[antigravity gemini-4-neon]`
- Branch: `antigravity/docs-design-73-wave-41-lean-build-and-worktree-relief`
- Scope: Docs-only architecture specification (Design 73), accepted decision record, 5 strictly disjoint Wave 41 task specs (`#5691`–`#5695`), and Tier 3 RFC (§6 only — no active Tier 3 task issues).

## What was inspected on `origin/main`

Before authoring Design 73 and sharding Wave 41, we verified every dependency version, file path, line-cap ceiling, lockfile resolution graph, and pnpm/Vitest API directly on `origin/main` (`494b57fab`):

- **Workspace dependency audit (`29` `package.json` files, `pnpm-lock.yaml` `222` packages / `222` snapshots / `2,639` lines):**
  - **Runtime non-workspace `dependencies` (1 total):** `tools/check/package.json` → `"yaml": "2.9.1"`, imported solely in `tools/check/src/{decisions.ts,tasks.ts,lockfile.ts}`. Confirmed `vite@8.3.8` declares `yaml` strictly as an optional peer (`peerDependenciesMeta.yaml.optional: true`), so removing it from `tools/check/package.json` drops `yaml@2.9.1` completely from `pnpm-lock.yaml` and yields **0 third-party runtime dependencies repo-wide**.
  - **Dev `devDependencies` (14 declarations across 2 files, 13 unique packages):** root `package.json` (`13` deps) plus a redundant `"playwright": "1.65.1"` in `tools/trace/package.json` (compare `tools/bench/package.json`, which declares zero `devDependencies` and resolves root `playwright`).
  - **Duplicate Cloudflare binary chain in `pnpm-lock.yaml`:** `@cloudflare/vite-plugin@1.70.0` pulls `miniflare@5.20261116.0-beta` → `workerd@1.20261116.1` + `sharp@0.35.5`, while `wrangler@4.164.0` pulls `miniflare@5.20261117.0-beta` → `workerd@1.20261117.1` + `sharp@0.35.5`. Both `workerd@1.20261117.1` and `miniflare@5.20261117.0-beta` are already resolved in `pnpm-lock.yaml` (strictly satisfying `minimumReleaseAge: 34560` / 24 days).
- **`pnpm@10.28.0` virtual store verification:**
  - Verified directly against pinned `pnpm@10.28.0` in an isolated scratch test that `enableGlobalVirtualStore: true` in `pnpm-workspace.yaml` is natively supported (`pnpm config get enable-global-virtual-store` → `true`, clean install with zero warnings).
- **Vitest 5.1.1 & Vite cache audit (`31` `vitest*.config.ts` files, `1,925` test files = `1,488` Node + `437` browser):**
  - Verified in `vitest@5.1.1` internals that `test.fsModuleCache` defaults to `true` and defaults `fsModuleCachePath` to `<workspaceRoot>/node_modules/.vitest-cache`.
  - Confirmed `packages/testkit/src/browser.ts` writes `node_modules/.vite-vitest-{isolated,copy}` and leaves `fsModuleCache` unset across `nodeTest()` / `browserTest()` (`20` configs), while `10` standalone `vitest.config.ts` files (including Layer 0 `packages/core/vitest.config.ts`, which cannot import Layer 0 `@arcward/testkit` per `tools/check/src/layers.ts`) also leave `fsModuleCache` unset.
- **Turborepo, collector state & god-file caps:**
  - Audited root `turbo.json` + all 8 package `turbo.json` overrides (`apps/{collector,web}`, `packages/{detmath,noise,render}`, `tools/{bench,models,surfaces}`), `tools/check/src/{run-check.ts,pkg-run.ts,affected-tests.ts,lockfile.ts,infra.test.ts}`, `tools/check/src/ratchets/bundle-budget.ts` (`didWebBuildSucceed`), `tools/bench/src/turbo-inputs.test.ts`, and `apps/web/vitest.config.test.ts`.
  - Verified `tools/check/src/run-check.ts` sits at `639/700` LOC against `god-files-allowlist.json`; new Wave 41 helpers (`cache-dir.ts`, `cache-cleanup.ts`, `yaml-lite.ts`, `dag-runner.ts`, `dag-cache.ts`, `collector-proxy.ts`) are scoped into focused `<= 600` LOC modules.
  - Audited `apps/web/vite.config.ts`, `apps/web/dev/{serve.ts,serve.test.ts}`, `apps/collector/src/{router.ts,headers.ts,test/worker.ts,test/global-setup.ts,test/d1-template.ts}`, and `tools/bench/gpu-checks/walking-skeleton.ts`.

## What was authored

1. `docs/design/73-lean-zero-dep-build-and-worktree-architecture.md` — Empirical 41 GB disk/cache audit, Tier 1 + Tier 2 approved design, Wave 41 sharding table, and Tier 3 RFC (§6, proposal only).
2. `docs/design/README.md` — Appended Design 73 index row.
3. `docs/decisions/2026-12-13-lean-zero-dep-build-and-worktree-architecture.md` — Accepted decision record (`Decided by: Paul Kinlan (2026-12-13)`).
4. Five strictly disjoint Wave 41 task specs & matching GitHub issues (no `needs-planning`; `dependencies` label on lockfile PRs `#5692`–`#5695`):
   - `#5691` — `docs/tasks/build-worktree-cache-relief.md` (Tier 1A — code only, zero lockfile edits)
   - `#5692` — `docs/tasks/deps-dedupe-workerd-and-shared-store.md` (Tier 1B — `dependencies` PR)
   - `#5693` — `docs/tasks/deps-remove-yaml-zero-runtime-deps.md` (Tier 2A — `dependencies` PR)
   - `#5694` — `docs/tasks/deps-replace-turbo-native-dag-runner.md` (Tier 2B — `dependencies` PR)
   - `#5695` — `docs/tasks/deps-remove-cloudflare-vite-plugin.md` (Tier 2C — `dependencies` PR)

## Verification

- Verified strictly docs-only diff (zero edits to `packages/**`, `apps/**`, `tools/**`, `package.json`, or `pnpm-lock.yaml`).
- Verified zero local filesystem paths, secrets, or disallowed model tags across all authored files and created GitHub issues.
- Verified `pnpm check` passes cleanly on the committed SHA (including task YAML frontmatter, cycle check, decision attribution, lockfile, and repository hygiene checks).

# Wave 41: Lean Zero-Dep Build, Worktree Cache Relief & Third-Party Dependency Removal

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul Kinlan (2026-12-13)

## Context

Multi-worktree parallel development on shared hosts and remote VMs accumulated **~41 GB** of redundant tooling caches and duplicated native binaries despite Arcward's game client and Cloudflare Worker already having **zero** third-party runtime dependencies:

1. **Per-worktree Vitest & Vite caches (`~2.8 GiB` / `~96k` files per worktree):** `vitest@5.1.1` enables `fsModuleCache: true` by default and writes to `<worktree>/node_modules/.vitest-cache`, while `packages/testkit/src/browser.ts` puts Vite caches inside `node_modules/.vite-vitest-{isolated,copy}` with no size bound.
2. **Duplicated native binaries per worktree (`582 MB–1.16 GiB` per worktree):** `pnpm-lock.yaml` resolves two versions of `workerd` (`1.20261116.1` via `@cloudflare/vite-plugin@1.70.0` → `miniflare@5.20261116.0-beta` and `1.20261117.1` via `wrangler@4.164.0` → `miniflare@5.20261117.0-beta`) alongside `sharp`, `esbuild`, and `turbo`, materialized independently in every worktree without pnpm's shared global virtual store.
3. **Unbounded `.turbo/cache` (`~22 GiB`):** `turbo.json` tarballs `227 MB` `apps/web/dist/**` on every build hash change with no size-bounded LRU eviction.
4. **Leaked `apps/collector/.wrangler/state/v3` (`~958 MB` per worktree):** Standalone Vite dev-server callers without `VITEST=1` and interrupted collector test runs leave behind persistent local Miniflare/D1 state directories.
5. **Replaceable third-party tooling dependencies:** `yaml@2.9.1` in `tools/check/package.json` is the sole non-workspace runtime dependency across all 29 `package.json` files; `turbo@2.11.12` and `@cloudflare/vite-plugin@1.70.0` are replaceable with small zero-dep workspace modules.

## Decision

Paul Kinlan approved **Option 1 (`A1`) — Wave 41 / Design 73** (`docs/design/73-lean-zero-dep-build-and-worktree-architecture.md`):

1. **Ship Tier 1 + Tier 2 immediately** across 5 strictly disjoint tasks (`#5691`–`#5695`), with every `pnpm-lock.yaml` / root-file change isolated in its own small `dependencies` PR per `AGENTS.md` Rule 5:
   - **Tier 1A (`#5691`, `build-worktree-cache-relief`, code-only, zero lockfile changes):** Move Vitest `fsModuleCache` and Vite `cacheDir` out of `node_modules/` into a host-shared cache root (`ARCWARD_CACHE_DIR` / `$XDG_CACHE_HOME/arcward`, or `fsModuleCache: false` on ephemeral worktrees or CI), add automatic `<= 512 MB` LRU eviction on `pnpm check` plus `pnpm clean:caches`, and guarantee ephemeral `os.tmpdir()` cleanup for `apps/collector` test `.wrangler` state.
   - **Tier 1B (`#5692`, `deps-dedupe-workerd-and-shared-store`, `dependencies` PR):** Pin single `workerd@1.20261117.1` and `miniflare@5.20261117.0-beta` versions via `pnpm.overrides` (already in `pnpm-lock.yaml`, respecting 24-day `minimumReleaseAge`), enable `enableGlobalVirtualStore: true` in `pnpm-workspace.yaml` (verified on `pnpm@10.28.0`), and remove duplicate `playwright` from `tools/trace/package.json`.
   - **Tier 2A (`#5693`, `deps-remove-yaml-zero-runtime-deps`, `dependencies` PR):** Replace `yaml@2.9.1` in `tools/check/src/{decisions,tasks,lockfile}.ts` with a ~120-line zero-dep strict frontmatter & lockfile parser (`tools/check/src/yaml-lite.ts`), reaching **0 third-party runtime dependencies repo-wide**.
   - **Tier 2B (`#5694`, `deps-replace-turbo-native-dag-runner`, `dependencies` PR):** Replace `turbo@2.11.12` (`-35–48 MB` bin, eliminates `22 GiB` `.turbo/cache` forever) with a ~250-line zero-dep native topological DAG runner in `tools/check/` with a bounded `<= 1 GiB` shared LRU hash cache that never tarballs `apps/web/dist/**`.
   - **Tier 2C (`#5695`, `deps-remove-cloudflare-vite-plugin`, `dependencies` PR):** Replace `@cloudflare/vite-plugin@1.70.0` in `apps/web/vite.config.ts` with a direct dev proxy & COOP/COEP middleware (`apps/web/dev/collector-proxy.ts`), severing the second `miniflare`/`workerd`/`sharp` chain completely out of frontend dev/test servers.
2. **Document Tier 3 as an RFC only inside Design 73 (§6):** Migrating the `1,488` pure-TS Node tests from Vitest to native `node:test` and replacing `playwright` + `@vitest/browser-playwright` with a direct CDP WebSocket browser runner is recorded as a design RFC awaiting Paul's future approval. **No active Tier 3 `task` issues are opened in Wave 41.**

### Wave 41 Task Sharding

| Tier | Issue | Task ID | Type | Size | Package | Depends on |
| --- | --- | --- | --- | :---: | --- | --- |
| 1A | `#5691` | `build-worktree-cache-relief` | Code-only (zero lockfile) | M | `packages/testkit` (+ `tools/check`, `apps/collector`) | None |
| 1B | `#5692` | `deps-dedupe-workerd-and-shared-store` | `dependencies` PR | M | `root` (+ `tools/trace`) | None |
| 2A | `#5693` | `deps-remove-yaml-zero-runtime-deps` | `dependencies` PR | M | `tools/check` | `#5692` |
| 2B | `#5694` | `deps-replace-turbo-native-dag-runner` | `dependencies` PR | M | `tools/check` (+ `root`) | `#5691`, `#5692` |
| 2C | `#5695` | `deps-remove-cloudflare-vite-plugin` | `dependencies` PR | M | `apps/web` (+ `root`) | `#5692` |

## Consequences

- **Immediate multi-worktree disk relief:** Eliminates per-worktree `2.8 GiB` Vitest caches, deduplicates `workerd`/`miniflare` immediately, shares one host virtual store across all worktrees, caps cache growth with automatic LRU eviction (`<= 512 MB` Vitest/Vite, `<= 1 GiB` DAG runner), and stops `.wrangler/state` test leaks.
- **Zero runtime third-party dependencies repository-wide:** Deleting `yaml` from `tools/check/package.json` removes the final non-workspace `dependencies` entry across all 29 packages.
- **Cleaner lockfile & faster frontend dev/GPU-check startup:** Removing `turbo` and `@cloudflare/vite-plugin` drops their native binaries and severs `miniflare`/`workerd`/`sharp` from Vite dev servers and GPU checks while preserving `wrangler` for `apps/collector` deploys and Worker tests.
- **Zero risk to existing guardrails:** Preserves `minimumReleaseAge: 34560` (no new packages added), Linux CI optional binary twins (`checkLockfile`), god-file line caps, Layer 0 import isolation, `bundle-budget`, and `pnpm check` output/timing parsing.
- **Tier 3 stays safely gated:** Future `node:test` and raw CDP migrations remain documented in Design 73 §6 until Paul explicitly approves a follow-up wave.

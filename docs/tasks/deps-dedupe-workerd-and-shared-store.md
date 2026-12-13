---
id: deps-dedupe-workerd-and-shared-store
title: "Dedupe workerd & miniflare via pnpm.overrides, enable pnpm global virtual store, and remove duplicate tools/trace playwright"
milestone: M4
wave: 41
package: root
owns:
  - package.json
  - pnpm-workspace.yaml
  - tools/trace/package.json
  - pnpm-lock.yaml
depends_on: []
critical_path: true
size: M
design: [73-lean-zero-dep-build-and-worktree-architecture.md, 09-parallel-development.md]
---

## Goal

Collapse the duplicate `workerd` (`1.20261116.1` + `1.20261117.1`) and `miniflare` (`5.20261116.0-beta` + `5.20261117.0-beta`) resolution chains in `pnpm-lock.yaml` down to one pinned version pair via `pnpm.overrides`, enable `pnpm@10.28.0`'s host-shared global virtual store (`enableGlobalVirtualStore: true`) so local git worktrees stop duplicating `582 MB–1.16 GiB` of native binaries per worktree, and remove the duplicate `playwright` declaration from `tools/trace/package.json`, tracked in `#5692` (Wave 41 Tier 1B, dedicated `dependencies` PR per `AGENTS.md` Rule 5).

## Consumes

- Root `package.json` (`pnpm.overrides`, `devDependencies`, `packageManager: "pnpm@10.28.0"`)
- `pnpm-workspace.yaml` (`onlyBuiltDependencies: [esbuild, workerd]`, `minimumReleaseAge: 34560`)
- `tools/trace/package.json` and `tools/bench/package.json` (reference pattern: resolves `playwright` from root `package.json`)
- `tools/check/src/lockfile.ts` (`checkLockfile` guard for Linux CI optional binaries)
- `docs/design/73-lean-zero-dep-build-and-worktree-architecture.md` (§1, §3.2)

## Produces

- `package.json`:
  - Updates `pnpm.overrides` to pin `"workerd": "1.20261117.1"` and `"miniflare": "5.20261117.0-beta"` alongside the existing `"ws@>=8.0.0 <8.23.0": "8.23.0"` override. Both versions are already present in `pnpm-lock.yaml`, preserving `minimumReleaseAge: 34560` (24 days, `AGENTS.md` Rule 10) with zero new packages introduced.
- `pnpm-workspace.yaml`:
  - Enables `enableGlobalVirtualStore: true` (empirically verified on `pnpm@10.28.0`) with a concise comment linking Design 73, while preserving `onlyBuiltDependencies: [esbuild, workerd]` and `minimumReleaseAge: 34560`.
- `tools/trace/package.json`:
  - Removes the redundant `"devDependencies": { "playwright": "1.65.1" }` entry (still resolved cleanly from root `package.json`).
- `pnpm-lock.yaml`:
  - Regenerated cleanly with exactly **1** `workerd@1.20261117.1` package/snapshot, **1** `miniflare@5.20261117.0-beta` package/snapshot, zero `workerd@1.20261116.1` or `miniflare@5.20261116.0-beta` entries, and all Linux CI optional binary twins preserved (`@cloudflare/workerd-linux-64`, `@cloudflare/workerd-linux-arm64`, `@esbuild/linux-x64`, `@biomejs/cli-linux-x64`, `@rolldown/binding-linux-x64-gnu`, `@turbo/linux-64`).

## Steps

1. Edit `package.json` (`pnpm.overrides` only) to pin `"workerd": "1.20261117.1"` and `"miniflare": "5.20261117.0-beta"`.
2. Add `enableGlobalVirtualStore: true` to `pnpm-workspace.yaml` (keeping `onlyBuiltDependencies` and `minimumReleaseAge: 34560` untouched).
3. Remove the duplicate `"devDependencies": { "playwright": "1.65.1" }` block from `tools/trace/package.json`.
4. Run `pnpm install` (never modify `minimumReleaseAgeExclude`) and inspect `pnpm-lock.yaml` to verify:
   - Only `workerd@1.20261117.1` and `miniflare@5.20261117.0-beta` remain.
   - `node tools/check/src/cli.ts` (`checkLockfile`) passes with zero missing Linux optional binaries.
5. Verify global virtual store compatibility across workspace tooling & binaries:
   - `pnpm --filter @arcward/collector test:node` (verifies `workerd` + `wrangler` binary resolution & D1 migrations).
   - `pnpm --filter @arcward/collector build` (verifies `tools/check/src/collector-build.ts` dry-run).
   - `pnpm --filter @arcward/web test:node` (verifies `apps/web/dev/serve.test.ts` works with `@cloudflare/vite-plugin@1.70.0` + overridden `miniflare@5.20261117.0-beta` / `workerd@1.20261117.1`).
   - `pnpm --filter @arcward/tool-trace test:node` and `pnpm --filter @arcward/tool-trace typecheck` (verifies root `playwright` resolution).
   - Verify `CI=true pnpm install --frozen-lockfile` succeeds cleanly (confirming CI behavior).
6. Run `pnpm check --strict` and record before/after `pnpm-lock.yaml` package count and worktree `node_modules` disk measurements in `docs/log/YYYY-MM-DD-deps-dedupe-workerd-and-shared-store.md`.

## Definition of done

- `pnpm-lock.yaml` contains exactly one `workerd` version (`1.20261117.1`) and one `miniflare` version (`5.20261117.0-beta`), with `checkLockfile` passing for all Linux CI optional twins.
- `pnpm-workspace.yaml` sets `enableGlobalVirtualStore: true`, `pnpm config get enable-global-virtual-store` prints `true`, and `minimumReleaseAge: 34560` is unchanged with zero exclusions.
- `tools/trace/package.json` no longer duplicates `playwright`, and `@arcward/tool-trace`, `@arcward/collector`, and `@arcward/web` typecheck/build/test cleanly.
- PR carries the `dependencies` label, touches only the four owned files plus the log file, and `pnpm check --strict` passes cleanly. (Dependency/tooling change — no visible change on the game page.)

## Out of scope

- Moving Vitest/Vite caches out of `node_modules/` (`build-worktree-cache-relief`, `#5691`).
- Removing `yaml` (`#5693`), `turbo` (`#5694`), or `@cloudflare/vite-plugin` (`#5695`).

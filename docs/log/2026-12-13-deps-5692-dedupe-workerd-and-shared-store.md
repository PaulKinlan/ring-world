# 2026-12-13 — Wave 41 Tier 1B (`#5692`): Dedupe `workerd`/`miniflare`, Enable pnpm Global Virtual Store & Drop Duplicate `tools/trace` Playwright

- Agent: `[antigravity gemini-4-neon]`
- Issue: `#5692` (`docs/tasks/deps-dedupe-workerd-and-shared-store.md`)
- Branch: `antigravity/deps-5692-dedupe-workerd-and-shared-store`
- Design / Decision: `docs/design/73-lean-zero-dep-build-and-worktree-architecture.md` (§1, §3.2), `docs/decisions/2026-12-13-lean-zero-dep-build-and-worktree-architecture.md`
- Scope: Dedicated `dependencies` PR (`AGENTS.md` Rule 5) touching only `package.json` (`pnpm.overrides`), `pnpm-workspace.yaml`, `tools/trace/package.json`, `pnpm-lock.yaml`, and this log.

## Changes Made

1. **`package.json` (`pnpm.overrides`):**
   - Added `"workerd": "1.20261117.1"` and `"miniflare": "5.20261117.0-beta"` alongside `"ws@>=8.0.0 <8.23.0": "8.23.0"`.
   - Both versions were already resolved in `pnpm-lock.yaml` on `origin/main` (via `wrangler@4.164.0`), so zero new packages are introduced and `minimumReleaseAge: 34560` (24 days, `AGENTS.md` Rule 10) remains untouched with zero exclusions.
2. **`pnpm-workspace.yaml`:**
   - Enabled `enableGlobalVirtualStore: true` (natively supported by pinned `pnpm@10.28.0`: `pnpm config get enable-global-virtual-store` reports `true` both locally and with `CI=true`).
   - Preserved `onlyBuiltDependencies: [esbuild, workerd]` and `minimumReleaseAge: 34560`.
3. **`tools/trace/package.json`:**
   - Removed the redundant `"devDependencies": { "playwright": "1.65.1" }` declaration; `@arcward/tool-trace` resolves root `playwright@1.65.1` identically to `@arcward/tool-bench`.
4. **`pnpm-lock.yaml`:**
   - Removed only the duplicate `workerd@1.20261116.1` (+ its 5 platform binaries), `miniflare@5.20261116.0-beta`, and `tools/trace`'s duplicate `playwright` importer entry (`+5/-87` lines).
   - Preserved all existing cross-platform optional binaries (`darwin-64`, `darwin-arm64`, `linux-64`, `linux-arm64`, `windows-64`, and Biome `musl` twins) and verified clean `pnpm install --frozen-lockfile --offline` from scratch (`3.0 s`) and idempotent re-run (`Already up to date`, `1.9 s`).

## Measured Before vs. After (Fresh Worktree Install, macOS arm64, `pnpm@10.28.0`)

| Metric | Before (`origin/main` `f4e574301`) | After (`#5692`) | Delta |
| --- | ---: | ---: | ---: |
| Worktree `node_modules` size (fresh install) | `910 MiB` (`931,748 KiB`) | **`168 KiB`** (`0.16 MiB`) | **`-910 MiB` (`-99.98%`)** |
| Worktree `node_modules/.pnpm` size | `910 MiB` (`931,692 KiB`) | **`112 KiB`** (`0.11 MiB`) | **`-910 MiB` (`-99.99%`)** |
| `workerd` binaries inside worktree `node_modules/.pnpm` | **`4` copies** (`578 MiB`: `2× 144M` `1.20261116.1` + `2× 145M` `1.20261117.1`, distinct inodes) | **`0` copies in worktree** (`1` version `1.20261117.1` linked from shared host virtual store) | **`-4` copies / `-578 MiB` per worktree** |
| `pnpm-lock.yaml` resolved packages / snapshots | `222` / `222` (`2,639` lines, `84,567 B`) | **`215` / `215`** (`2,557` lines, `81,846 B`) | `-7` duplicate packages/snapshots (`-82` lines) |
| `workerd` / `miniflare` versions in lockfile | `2` / `2` | **`1` / `1`** (`1.20261117.1` / `5.20261117.0-beta`) | `-1` `workerd`, `-1` `miniflare` |

Note: On first test run, Vitest 5.1.1 still created `25 MiB` in `node_modules/.vitest-cache` (tracked separately by Tier 1A `#5691`, `build-worktree-cache-relief`, which moves Vitest/Vite caches out of `node_modules`).

## Compatibility Verification Under `enableGlobalVirtualStore: true`

- `pnpm install --frozen-lockfile --offline` (cold after deleting all `node_modules`): **PASS** (`3.0 s`), second run `Already up to date` (`1.9 s`).
- `node tools/check/src/cli.ts --skip-bundle-budget` (including `checkLockfile` Linux optional twins): **PASS**.
- `pnpm --filter @arcward/tool-trace typecheck && lint && test:node`: **PASS** (`tsc` clean, `biome` clean, `3/3` files / `16/16` tests in `256 ms`).
- `pnpm --filter @arcward/web build`: **PASS** (`vite@8.3.8`, `2,970` modules built in `2.24 s`).
- `pnpm --filter @arcward/collector build`: **PASS** (`wrangler deploy --dry-run` via `tools/check/src/collector-build.ts`).
- `pnpm --filter @arcward/web exec vitest run --project node dev/serve.test.ts vite.config.test.ts`: **PASS** (`@cloudflare/vite-plugin@1.70.0` cleanly runs overridden `miniflare@5.20261117.0-beta` / `workerd@1.20261117.1` under global virtual store).
- `pnpm --filter @arcward/collector test:node`: **PASS** (`61/61` test files, `459/459` tests in `15.91 s`, live `workerd` + D1 migrations + Durable Objects).
- Full workspace Part-1 verification (`TURBO_FORCE=true pnpm check --strict --browser=none`): executed on the committed HEAD and recorded on the PR. (Pure dependency/tooling PR — no visible change on the game page.)

# 73. Lean Zero-Dep Build, Worktree Cache Relief & Third-Party Dependency Removal

- Status: **accepted for Tier 1 + Tier 2** (`docs/decisions/2026-12-13-lean-zero-dep-build-and-worktree-architecture.md`, Wave 41, `#5691`–`#5695`); **Tier 3 (§6) is RFC-only** awaiting Paul's future go-ahead.
- Date: 2026-12-13
- Related: [08-performance-and-observability.md](08-performance-and-observability.md), [09-parallel-development.md](09-parallel-development.md), `docs/decisions/2026-12-08-dependency-minimum-age.md`, `docs/decisions/2026-12-10-agents-run-the-check.md`

---

## 1. Empirical Audit: Why Multi-Worktree Disk Usage Exploded to 41 GB

Arcward runs parallel contributor and agent sessions across isolated git worktrees on shared hosts and remote VMs. Auditing live multi-worktree checkouts on `origin/main` (`494b57fab`) uncovered a **41 GB** disk explosion driven by four compounding tooling behaviours — none of which belong to the game runtime itself (Arcward's browser client and Worker runtime already ship with **zero** third-party runtime packages):

| Root cause | Measured footprint | Why it happens on `origin/main` |
| --- | --- | --- |
| **1. Per-worktree Vitest `fsModuleCache` + Vite pre-bundle caches** | **`~2.8 GiB` / `~96,000` files per worktree** in `node_modules/.vitest-cache`, plus `node_modules/.vite-vitest-{isolated,copy}` | `vitest@5.1.1` promotes `fsModuleCache` to top-level **enabled by default (`resolved.fsModuleCache ??= true`)** and resolves its default path to `<workspaceRoot>/node_modules/.vitest-cache`. Meanwhile `packages/testkit/src/browser.ts` sets Vite `cacheDir` to `node_modules/.vite-vitest-isolated` / `node_modules/.vite-vitest-copy`, and 11 standalone `vitest.config.ts` configs leave `fsModuleCache` unset. Every ephemeral worktree duplicates tens of thousands of transformed ESM cache files with no size bound. |
| **2. Duplicate native binaries per worktree (`workerd`, `miniflare`, `sharp`, `esbuild`, `turbo`)** | **`582 MB–1.16 GiB` per worktree** when un-hardlinked across worktrees (`~142–150 MB` × 2 `workerd` versions + `~12–13 MB` × 2 `miniflare` + `~18 MB` `sharp`/`libvips` + `~10 MB` `esbuild` + `~35–48 MB` `turbo`) | `pnpm-lock.yaml` (`222` resolved packages, `2,639` lines) resolves **two** incompatible Cloudflare runtime chains simultaneously: `@cloudflare/vite-plugin@1.70.0` pulls `miniflare@5.20261116.0-beta` → `workerd@1.20261116.1` + `sharp@0.35.5`, while `wrangler@4.164.0` pulls `miniflare@5.20261117.0-beta` → `workerd@1.20261117.1` + `sharp@0.35.5`. Because `pnpm-workspace.yaml` does not enable pnpm 10's global virtual store (`enableGlobalVirtualStore: true`), every worktree materializes its own `.pnpm/` tree. |
| **3. Unbounded `.turbo/cache` tarballing `apps/web/dist/**`** | **`~22 GiB`** accumulated across runs (tarballing **`~227 MB`** `apps/web/dist/**` on every build hash change) | `turbo.json` and `apps/web/turbo.json` list `"outputs": ["dist/**"]` on `build`. Turborepo has no built-in size-bounded LRU eviction, so every branch commit that changes web sources or assets archives another ~227 MB build artifact tarball into `.turbo/cache` (or `ARCWARD_TURBO_CACHE_DIR`). |
| **4. Leaked `apps/collector/.wrangler/state/v3` SQLite / DO / asset state** | **`~958 MB` per worktree** | `apps/web/vite.config.ts` defaults `cloudflareDevOptions(isVitest)` to `{ persistState: { path: COLLECTOR_STATE } }` whenever `process.env.VITEST` is unset — including standalone `createServer({ configFile: 'apps/web/vite.config.ts' })` callers such as `tools/bench/gpu-checks/walking-skeleton.ts` — and `apps/collector` test helpers lack `SIGINT`/`SIGTERM` cleanup guards and leak checks against `apps/collector/.wrangler/state`. |

### Current Dependency Inventory on `origin/main`

Across all **29** `package.json` files (`root` + `apps/*` + `packages/*` + `tools/*`), Arcward has:

- **Non-workspace runtime `dependencies` (1 total):**
  - `tools/check/package.json`: `"yaml": "2.9.1"` — imported in exactly three files (`tools/check/src/decisions.ts`, `tools/check/src/tasks.ts`, `tools/check/src/lockfile.ts`).
- **Non-workspace `devDependencies` (14 declarations, 13 unique packages):**
  - Root `package.json` (13): `@biomejs/biome@2.6.8`, `@cloudflare/vite-plugin@1.70.0`, `@cloudflare/workers-types@5.20261118.1`, `@types/node@22.20.5`, `@vitest/browser@5.1.1`, `@vitest/browser-playwright@5.1.1`, `@webgpu/types@0.1.74`, `playwright@1.65.1`, `turbo@2.11.12`, `typescript@7.0.2`, `vite@8.3.8`, `vitest@5.1.1`, `wrangler@4.164.0`.
  - `tools/trace/package.json` (1 duplicate): `"playwright": "1.65.1"` (already declared in root `package.json`; compare `tools/bench/package.json` which imports `playwright` directly from root with zero local `devDependencies`).
- **Test suite footprint:** **1,925** test files (`1,488` pure Node `*.test.ts` + `437` browser `*.browser.test.ts`), configured across **31** `vitest*.config.ts` files (`20` consuming `@arcward/testkit`, `11` standalone `defineConfig` configs).

---

## 2. Three-Tier Architecture & Approval Scope

Paul Kinlan approved shipping **Tier 1** and **Tier 2** immediately in Wave 41 (each `pnpm-lock.yaml` / root-file change isolated in its own small `dependencies` PR per `AGENTS.md` Rule 5), and documenting **Tier 3** as an RFC (§6) without opening active Tier 3 task issues yet.

```mermaid
flowchart LR
  subgraph Tier1["Tier 1 — Immediate Worktree Relief (Wave 41, Approved)"]
    T1A["1A: build-worktree-cache-relief (#5691)\nCode-only, zero lockfile edits"]
    T1B["1B: deps-dedupe-workerd-and-shared-store (#5692)\nDedicated dependencies PR"]
  end
  subgraph Tier2["Tier 2 — Delete Replaceable 3P Tooling Deps (Wave 41, Approved)"]
    T2A["2A: deps-remove-yaml-zero-runtime-deps (#5693)\n0 runtime 3P deps repo-wide"]
    T2B["2B: deps-replace-turbo-native-dag-runner (#5694)\n-48 MB bin, no 22 GiB .turbo/cache"]
    T2C["2C: deps-remove-cloudflare-vite-plugin (#5695)\nSever miniflare/workerd/sharp from Vite"]
  end
  subgraph Tier3["Tier 3 — RFC Only (Awaits Future Approval)"]
    T3A["Node tests (1,488 files) -> node:test"]
    T3B["Browser tests (437 files) -> raw CDP WebSocket runner"]
  end

  T1B --> T2A
  T1A --> T2B
  T1B --> T2B
  T1B --> T2C
  T2B -. RFC .-> T3A
  T2C -. RFC .-> T3B
```

### Target Disk & Dependency Reductions (Tier 1 + Tier 2 Complete)

| Metric | `origin/main` baseline | Post-Tier 1 (`#5691`, `#5692`) | Post-Tier 2 (`#5693`–`#5695`) |
| --- | ---: | ---: | ---: |
| Non-workspace runtime `dependencies` | `1` (`yaml`) | `1` (`yaml`) | **`0`** |
| `workerd` / `miniflare` versions in lockfile | `2` / `2` | **`1` / `1`** | **`1` / `1`** (collector-only, never loaded by Vite) |
| Per-worktree `node_modules/.vitest-cache` | `~2.8 GiB` (`~96k` files) | **`0 B`** (moved to bounded `<= 512 MB` host cache or disabled) | **`0 B`** |
| Per-worktree `.pnpm` native binary duplication | `582 MB–1.16 GiB` × `N` worktrees | **`1×` host-shared** (`enableGlobalVirtualStore: true`) | **`1×` host-shared**, minus `turbo` (`-35–48 MB`) & `@cloudflare/vite-plugin` |
| Task-runner cache (`.turbo/cache` vs native DAG) | Unbounded (`~22 GiB`, tarballs `227 MB` `dist/**`) | Unbounded (manual `clean:caches`) | **`<= 1 GiB` hard LRU cap** (receipts/logs only; **never tarballs `dist/**`**) |
| Leaked `apps/collector/.wrangler/state/v3` in tests/checks | Up to `~958 MB` / worktree | **`0 B`** in collector tests + `clean:caches` sweep | **`0 B`** in Vite GPU checks, route tests, and collector tests |

---

## 3. Tier 1: Immediate Worktree Relief

### 3.1 Tier 1A — `build-worktree-cache-relief` (`#5691`, Code-Only, Zero Lockfile Changes)

**Objective:** Immediately stop every worktree from writing `node_modules/.vitest-cache`, `node_modules/.vite-vitest-*`, and leaked `apps/collector/.wrangler/state` without modifying `pnpm-lock.yaml`.

#### 3.1.1 Host-Shared Cache Root & Ephemeral Toggle (`packages/testkit/src/cache-dir.ts`)
- Resolve the host cache root in deterministic priority order:
  1. `ARCWARD_CACHE_DIR` (validated absolute path; reject control characters and `..` segments, mirroring `resolveSharedTurboCacheArgs` in `tools/check/src/affected-tests.ts`).
  2. `$XDG_CACHE_HOME/arcward` (when `XDG_CACHE_HOME` is a valid absolute path).
  3. `join(os.homedir(), '.cache', 'arcward')` (fallback to `join(os.tmpdir(), 'arcward-cache-<uid>')` when `homedir()` is unavailable or unwritable).
- Control Vitest's `fsModuleCache` cleanly via `resolveVitestCacheConfig(pkgKey, options)`:
  - When `ARCWARD_EPHEMERAL_CACHE=1`, `ARCWARD_VITEST_FS_CACHE=0`, or `CI=true`: set `fsModuleCache: false` (zero on-disk module transform cache created).
  - Otherwise: set `fsModuleCache: true` and `fsModuleCachePath: join(cacheRoot, 'vitest', pkgKey)` — **outside `node_modules/`** and shared across worktrees on the same host.
  - Set Vite's `cacheDir` for `browserTest()` to `join(cacheRoot, 'vite', `${pkgKey}-${isolated ? 'isolated' : 'copy'}`)` unless an explicit `opts.cacheDir` is passed (preserving the override hook tested in `packages/testkit/src/index.test.ts`).
- Wire `resolveVitestCacheConfig()` into **both** `nodeTest()` and `browserTest()` inside `packages/testkit/src/browser.ts` (covering all 20 `@arcward/testkit`-backed configs automatically).
- Update the **10 standalone `vitest.config.ts` files** that do not import `@arcward/testkit` (`apps/collector`, `packages/core`, `packages/capabilities`, `packages/perfkit`, `tools/bench`, `tools/check`, `tools/logs`, `tools/models`, `tools/new-package`, `tools/trace` — note that `packages/core` and `packages/testkit` are both Layer 0, so Layer 0 packages must **never** import `@arcward/testkit` per `tools/check/src/layers.ts`):
  - Disable `fsModuleCache` by default (`fsModuleCache: process.env.ARCWARD_VITEST_FS_CACHE === '1'`) or route `fsModuleCachePath` via a 4-line `node:os`/`node:path` expression when explicitly opted in. None of these standalone packages ever write into `node_modules/.vitest-cache`.

#### 3.1.2 Automatic cache pruning & `pnpm clean:caches` (`tools/check/src/cache-prune.ts`)

`run-check.ts` and `pnpm clean:caches` both call `pruneBuildCaches()`. Within each bucket, it removes files oldest modification first until it reaches the target or runs out of eligible files. Files modified in the last 10 minutes are protected by default, so a bucket can stay over target.

| Default bucket | Directories | Default target | CLI override |
| --- | --- | ---: | --- |
| Vitest/Vite | `<cacheRoot>/vitest` and `<cacheRoot>/vite` combined | 512 MiB | `--vitest-max-mb=N` or `--max-mb=N` |
| Turbo/DAG | `.turbo/cache`, `<cacheRoot>/dag` and any configured shared Turbo cache | 1024 MiB | `--turbo-max-mb=N` |
| Legacy | Root `node_modules/.vitest-cache` and `node_modules/.vite-vitest-*` | 0 MiB | — |
| Wrangler | Collector observability traces and collector/web `.wrangler/tmp` (not D1) | 64 MiB | `--observability-max-mb=N` |

`pnpm clean:caches --dry-run --max-mb=0` previews the normal sweep with only the Vitest/Vite target set to zero. It still protects recent files. `--all` adds a zero-target bucket for `os.tmpdir()` directories named `arcward-collector-*` or `arcward-csp-*` and `apps/web/node_modules/.cache/arcward-wb`, with a one-hour minimum file age. `--force` removes both age limits across the selected buckets without changing their targets.

#### 3.1.3 Ephemeral `apps/collector` Test `.wrangler` State Isolation
- Audit and harden `apps/collector/src/test/{worker.ts,global-setup.ts,d1-template.ts}`:
  - Keep every `startTestWorker()` state dir and `global-setup.ts` D1 migration template strictly inside `os.tmpdir()` (`arcward-collector-*`, `arcward-collector-d1-*`).
  - Register `SIGINT` / `SIGTERM` / `exit` cleanup handlers in `global-setup.ts` and `worker.ts` (tracking active temp roots in a module `Set<string>`) so interrupted test runs still delete their SQLite/Miniflare state directories cleanly.
  - Add a unit/regression test verifying that running collector test setup/teardown creates **zero** files inside `apps/collector/.wrangler/state`.

---

### 3.2 Tier 1B — `deps-dedupe-workerd-and-shared-store` (`#5692`, Dedicated `dependencies` PR)

**Objective:** Collapse the duplicate `workerd` + `miniflare` resolution chain to one pinned pair, enable pnpm's host-shared global virtual store across worktrees, and drop the duplicate `playwright` declaration in `tools/trace/package.json`.

#### Verified Settings (`pnpm@10.28.0` & `minimumReleaseAge: 34560`)
1. **`package.json` (`pnpm.overrides`):**
   ```json
   "pnpm": {
     "overrides": {
       "ws@>=8.0.0 <8.23.0": "8.23.0",
       "workerd": "1.20261117.1",
       "miniflare": "5.20261117.0-beta"
     }
   }
   ```
   Both `workerd@1.20261117.1` and `miniflare@5.20261117.0-beta` are **already resolved in `pnpm-lock.yaml` on `origin/main`** (via `wrangler@4.164.0`), so they strictly satisfy `minimumReleaseAge: 34560` (24 days, `AGENTS.md` Rule 10) with zero new registry fetches or `minimumReleaseAgeExclude` exceptions.
2. **`pnpm-workspace.yaml` (`enableGlobalVirtualStore: true`):**
   - Empirically verified directly on the workspace's pinned `pnpm@10.28.0` binary: setting `enableGlobalVirtualStore: true` in `pnpm-workspace.yaml` reports `pnpm config get enable-global-virtual-store` → `true` and installs cleanly with zero warnings.
   - Instead of creating a full `<worktree>/node_modules/.pnpm/` virtual store in every git worktree, pnpm 10 links packages from a single host-shared virtual store (`<store-dir>/links`), collapsing `N × (582 MB–1.16 GiB)` down to **`1×`** across all worktrees on the host.
   - Note: `onlyBuiltDependencies: [esbuild, workerd]` and `minimumReleaseAge: 34560` remain intact. `tools/check/src/lockfile.ts` (`checkLockfile`) MUST continue passing, confirming every Darwin optional binary keeps its Linux x64/arm64 CI twin in `pnpm-lock.yaml`.
3. **`tools/trace/package.json`:**
   - Remove the duplicate `"devDependencies": { "playwright": "1.65.1" }` block. `tools/trace` resolves `playwright@1.65.1` from root `package.json`, matching `tools/bench/package.json` and `packages/testkit/package.json`.

---

## 4. Tier 2: Delete Replaceable Third-Party Build & Tooling Dependencies

Each Tier 2 task lands in its own small, reviewable `dependencies` PR (`AGENTS.md` Rule 5) sequenced cleanly after `#5692` (and `#5691` for Tier 2B).

### 4.1 Tier 2A — `deps-remove-yaml-zero-runtime-deps` (`#5693`, Dedicated `dependencies` PR)

**Objective:** Achieve **0 third-party runtime dependencies across the entire 29-package repository** by removing `yaml@2.9.1` from `tools/check/package.json`.

- **Exact usage audit on `origin/main`:**
  1. `tools/check/src/decisions.ts:4` — optional YAML frontmatter in `docs/decisions/*.md` (flat `status` / `decided_by` string fields).
  2. `tools/check/src/tasks.ts:4` — YAML frontmatter in `docs/tasks/*.md` (flat mapping of strings, booleans, whole numbers, block string lists under `owns:`, and inline flow string lists `[a, b, c]` under `depends_on:` / `design:`).
  3. `tools/check/src/lockfile.ts:4` — reads only top-level `packages:` keys, top-level `snapshots:` keys, and each `workerd@*` snapshot's `optionalDependencies:` keys from `pnpm-lock.yaml`.
- **Zero-dep replacement (`tools/check/src/yaml-lite.ts`, ~120 LOC):**
  - `parseFrontmatter(src: string): Record<string, unknown>`: strict line-oriented parser handling LF/CRLF, `#` comments (outside quotes), double/single-quoted strings with escapes (`\"`, `\\`, `\n`, `\t`, `''`), booleans (`true`/`false`), finite integers/numbers, block sequences (`- item`), and flow arrays (`[a, b, "c"]`), throwing clear syntax errors on malformed input (e.g. unclosed quotes, unclosed `[`, invalid non-mapping lines).
  - `parseLockfileSections(src: string): { packages: Record<string, true>; snapshots: Record<string, { optionalDependencies?: Record<string, string> }> }`: linear single-pass indentation scanner extracting top-level `packages:` keys (`indent === 2`), `snapshots:` keys (`indent === 2`), and nested `optionalDependencies:` maps (`indent === 6` under `optionalDependencies:` at `indent === 4`), stripping optional single/double quotes around scoped lockfile keys like `'@cloudflare/workerd-linux-64@1.20261117.1'`.
- **Verification:** `tools/check/src/yaml-lite.test.ts` asserts exact equivalence on synthetic edge cases AND parses all 300+ `docs/tasks/*.md`, all `docs/decisions/*.md`, and the live `pnpm-lock.yaml`. Because `vite@8.3.8` declares `yaml` strictly as an optional peer (`peerDependenciesMeta.yaml.optional: true`), regenerating `pnpm-lock.yaml` removes `yaml@2.9.1` completely.

### 4.2 Tier 2B — `deps-replace-turbo-native-dag-runner` (`#5694`, Dedicated `dependencies` PR)

**Objective:** Remove `turbo@2.11.12` (`~35–48 MB` native binary + unbounded `22 GiB` `.turbo/cache` tarballing `227 MB` `apps/web/dist/**`) and replace it with a ~250-line zero-dep native topological DAG runner in `tools/check/`.

- **Declarative Task Manifest (`workspace-tasks.json`):**
  - Replaces root `turbo.json` + the 8 per-package `turbo.json` overrides (`apps/collector`, `apps/web`, `packages/detmath`, `packages/noise`, `packages/render`, `tools/bench`, `tools/models`, `tools/surfaces`) with a single clean declarative manifest (or root `workspace-tasks.json` with `packages` overrides section) preserving **every** existing input glob, cross-package dependency edge (`transit`, `@arcward/web#build` before `@arcward/collector#build` & `@arcward/collector#test:browser`), and hashed env var (`ARCWARD_CHROMIUM`, `ARCWARD_NODE_ONLY`, `ARCWARD_WEBGPU_SOFTWARE`, `VK_DRIVER_FILES`).
  - Zero false-cache-hit regressions: `tools/check/src/infra.test.ts`, `tools/bench/src/turbo-inputs.test.ts`, and `apps/web/vitest.config.test.ts` are updated to verify the exact same input & env contracts against `workspace-tasks.json`.
- **Native Topological DAG Runner (`tools/check/src/dag/runner.ts`, `tools/check/src/dag/graph.ts` and `tools/check/src/dag/cache.ts`, each `<= 600` LOC):**
  - Discovers all 29 workspace packages via `readWorkspace(root)` (`tools/check/src/workspace.ts`).
  - Schedules tasks respecting workspace dependency order (`^transit` / explicit `pkg#task` edges) with bounded worker concurrency (`--concurrency=N`), `--continue`, `--filter=<pkg>` / `--filter=!<pkg>`, and `--affected` (computed from `git merge-base HEAD origin/main` changed files + workspace reverse-dependency closure + root config inputs).
  - Streams stdout/stderr with `<pkg>:<task>: ` line prefixes so `parseFileTimes()` (`tools/check/src/run-check.ts`) and `didWebBuildSucceed()` (`tools/check/src/ratchets/bundle-budget.ts`) continue working unchanged.
  - **Bounded `<= 1 GiB` shared host LRU hash cache (`<cacheRoot>/dag/`):**
    - Computes a deterministic SHA-256 input key over sorted matched input file contents + upstream dependency input hashes + declared task `env` vars + `node` major/minor version + `pnpm-lock.yaml` hash.
    - Stores **only** compact pass receipt JSON + captured log tail (`~2–20 KB` per task). **Never tarballs `apps/web/dist/**` (`227 MB`) or any `dist/**` directory.**
    - For tasks that produce on-disk artifacts (`@arcward/web#build`), a cache hit is accepted **only** if `apps/web/dist/index.html` exists in the current worktree and matches the recorded lightweight output manifest (file paths + sizes + mtime/SHA-256 of `index.html`); otherwise `vite build` runs cleanly (`~5–10 s`).
    - Reuses `evictCacheLru({ maxBytes: 1024 * 1024 * 1024 })` from Tier 1A (`#5691`) so the host DAG cache is hard-capped at `<= 1 GiB` forever.
    - Supports `ARCWARD_DAG_FORCE=1` (and honors legacy `TURBO_FORCE=1` / `TURBO_FORCE=true` so existing scripts and contributor muscle memory keep working seamlessly).
- **Wiring & Cleanup:**
  - `package.json`: remove `"turbo": "2.11.12"` from `devDependencies`; change `"build"` script to `"node tools/check/src/dag/runner.ts run build"`.
  - `tools/check/src/{pkg-run.ts,run-check.ts,affected-tests.ts}`: invoke the native DAG runner instead of `pnpm exec turbo run` / `turbo`.
  - `tools/check/src/lockfile.ts`: remove `['@turbo/darwin-arm64', '@turbo/linux-64']` from `REQUIRED_LINUX_OPTIONAL_PAIRS`.
  - `tools/check/src/pr-quality-guards.ts`: update `CODE_ROOT_FILES` (`turbo.json` → `workspace-tasks.json`).
  - Regenerate `pnpm-lock.yaml` — removes `turbo` and all `@turbo/*` native platform binaries (`-35–48 MB` per install).

### 4.3 Tier 2C — `deps-remove-cloudflare-vite-plugin` (`#5695`, Dedicated `dependencies` PR)

**Objective:** Remove `@cloudflare/vite-plugin@1.70.0` from `apps/web/vite.config.ts` and root `package.json`, replacing it with a small direct dev proxy + COOP/COEP middleware (`apps/web/dev/collector-proxy.ts`) so Vite frontend builds, Vitest route tests, and GPU checks never pull or boot a second `miniflare`/`workerd`/`sharp` chain.

- **Key architectural fact on `origin/main`:**
  - `apps/web/vite.config.ts` ALREADY excludes `cloudflare(...)` during `command === 'build'` (`vite build` emits plain static files to `apps/web/dist/`, deployed by Cloudflare Workers Builds via `apps/collector/wrangler.jsonc`).
  - `@cloudflare/vite-plugin` is ONLY used during `command === 'serve'` (`pnpm dev`, `pnpm wb`, `apps/web/dev/serve.test.ts`, and `tools/bench/gpu-checks/walking-skeleton.ts`) to attach COOP/COEP/CORP/Reporting-Endpoints headers and forward collector routes.
- **Direct Dev Proxy Design (`apps/web/dev/collector-proxy.ts`, `<= 600` LOC):**
  1. **Dev Security & Isolation Headers Middleware:** Attaches `Cross-Origin-Opener-Policy: same-origin; report-to="default"`, `Cross-Origin-Embedder-Policy: require-corp; report-to="default"`, `Cross-Origin-Resource-Policy: same-origin`, `Reporting-Endpoints: default="<origin>/_/reports"`, `Document-Policy: include-js-call-stacks-in-crash-reports`, `Permissions-Policy: compute-pressure=(self)`, `Vary: Cookie, Sec-GPC`, and `Content-Security-Policy-Report-Only` on Vite-served HTML/module/workbench/asset responses (respecting `arcward_telemetry=off` / `Sec-GPC: 1` and static subresource rules from `apps/collector/src/headers.ts`).
  2. **Collector Route Forwarding:** Identifies collector-owned routes cleanly — `/_/*`, `/admin`, `/admin/*`, `/mcp`, `/mcp/*`, `/api/*`, `/health`, `/r/*/fires*`, `/r/*/repairs*`, `/day/*/atlas*`, `/day/*/survey*`, `/day/*/postcard*` — and forwards HTTP requests **and WebSocket upgrades** (for `/_/presence/*`) to the local `apps/collector` Worker origin:
     - Under `pnpm dev` / `pnpm wb` (`apps/web/dev/serve.ts`): `serve.ts` runs `migrateLocalDb()`, boots the local collector Worker via `wrangler`'s `unstable_startWorker` on an ephemeral `127.0.0.1:0` loopback port (`ENV: 'dev'`, `persist: COLLECTOR_STATE` unless `ARCWARD_EPHEMERAL_COLLECTOR=1`), passes its URL into `collectorProxy({ targetUrl })`, and cleanly calls `worker.dispose()` on exit/`SIGINT`/`SIGTERM`.
     - Under standalone `createServer({ configFile: 'apps/web/vite.config.ts' })` (e.g., `apps/web/dev/serve.test.ts`, `tools/bench/gpu-checks/walking-skeleton.ts`): `collectorProxy` **lazily** starts an ephemeral `persist: false` collector Worker ONLY on the first request matching a collector route, and disposes it in Vite's `closeBundle`/`httpServer.on('close')` hook!
       - `tools/bench/gpu-checks/walking-skeleton.ts` (`?telemetry=off`) hits zero collector routes → **0 ms `workerd` boot, 0 bytes `.wrangler` state written!**
       - `apps/web/dev/serve.test.ts` hits `/_/health` → lazy ephemeral Worker returns `{ ok: true, env: 'dev' }`, then disposes cleanly with zero disk leaks!
  3. **SPA Route Fallback:** Cleanly rewrites `/r/*`, `/w/*`, and `/day/*` HTML navigations (non-API paths) to `/index.html` through Vite's `transformIndexHtml` with dev isolation headers intact so `/r/amber-hollow` and `/r/amber-hollow/tavu-mirel?t=0.5` serve `id="game"` identically to `origin/main`.
- **Dependency Removal:** Delete `"@cloudflare/vite-plugin": "1.70.0"` from root `package.json`, regenerate `pnpm-lock.yaml`, and verify `apps/web` `build` (`bundle-budget` ratchet), `test:node` (`serve.test.ts`, `vite.config.test.ts`), and `apps/collector` `test:node` + `test:browser` (`scripts/csp.browser.mjs`) all pass cleanly.

---

## 5. Wave 41 Sharding & Strictly Disjoint File Ownership

All 5 approved Wave 41 tasks are tracked as ready-to-claim GitHub issues (zero `needs-planning`) with disjoint implementation ownership and clear `pnpm-lock.yaml` sequencing:

| Tier | Issue | Task ID | Labels | Size | Critical Path | Primary `owns` | Depends on |
| --- | --- | --- | --- | :---: | :---: | --- | --- |
| **1A** | `#5691` | `build-worktree-cache-relief` | `task`, `enhancement`, `size-M` | M | Yes | `packages/testkit/src/{cache-dir*,browser.ts,index*}`, 10 standalone `vitest.config.ts`, `tools/check/src/{cache-prune*,run-check.ts}`, `apps/collector/src/test/{worker,global-setup,d1-template}*`, root `package.json` (`scripts.clean:caches`) — **ZERO `pnpm-lock.yaml` edits** | None (immediate) |
| **1B** | `#5692` | `deps-dedupe-workerd-and-shared-store` | `task`, `enhancement`, `size-M`, `dependencies` | M | Yes | `package.json` (`pnpm.overrides`), `pnpm-workspace.yaml`, `tools/trace/package.json`, `pnpm-lock.yaml` | None (immediate) |
| **2A** | `#5693` | `deps-remove-yaml-zero-runtime-deps` | `task`, `enhancement`, `size-M`, `dependencies` | M | No | `tools/check/src/{yaml-lite*,decisions.ts,tasks.ts,lockfile.ts}`, `tools/check/package.json`, `pnpm-lock.yaml` | `#5692` (lockfile sequencing; parser/tests can stage immediately) |
| **2B** | `#5694` | `deps-replace-turbo-native-dag-runner` | `task`, `enhancement`, `size-M`, `dependencies` | M | Yes | `workspace-tasks.json`, delete root + 8 package `turbo.json`, `tools/check/src/{dag/*.ts,pkg-run.ts,run-check.ts,affected-tests*,lockfile.ts,pr-quality-guards.ts,infra.test.ts}`, `tools/bench/src/turbo-inputs.test.ts`, `apps/web/vitest.config.test.ts`, `package.json`, `pnpm-lock.yaml` | `#5691`, `#5692` |
| **2C** | `#5695` | `deps-remove-cloudflare-vite-plugin` | `task`, `enhancement`, `size-M`, `dependencies` | M | No | `apps/web/dev/{collector-proxy*,serve.ts,serve.test.ts}`, `apps/web/vite.config{,.test}.ts`, `package.json`, `pnpm-lock.yaml` | `#5692` (code can stage in parallel; regenerate lockfile cleanly against `main`) |

### Safety & Ratchet Constraints Across Wave 41
- **Zero `@arcward/core` contract changes** across all 5 tasks.
- **God-file allowlist compliance:** `tools/check/src/run-check.ts` sits at `639/700` LOC on `origin/main` and `packages/testkit/src/provider.ts` sits at `762/762` LOC. Every new helper (`cache-dir.ts`, `cache-prune.ts`, `yaml-lite.ts`, `dag/runner.ts`, `dag/graph.ts`, `dag/cache.ts`, `collector-proxy.ts`) MUST live in its own focused `<= 600` LOC file.
- **Layer boundaries:** `packages/core` and `packages/testkit` are both Layer 0 (`tools/check/src/layers.ts`). Standalone Layer 0 `vitest.config.ts` files MUST NOT import `@arcward/testkit`.
- **24-day minimum release age (`AGENTS.md` Rule 10):** Zero new third-party dependencies are added in Wave 41; every change strictly pins existing lockfile versions or deletes third-party packages.
- **Linux CI lockfile twins (`checkLockfile`):** Every `dependencies` PR MUST preserve Linux x64/arm64 optional binaries for all remaining native packages (`workerd`, `esbuild`, `@biomejs/cli`, `@rolldown/binding`, plus `@turbo` until `#5694` removes `turbo`).

---

## 6. Tier 3 RFC (Proposal Only — Do NOT Open Task Issues Yet)

> **Status: RFC / Proposal Only.** Paul Kinlan approved shipping Tier 1 + Tier 2 in Wave 41 and capturing Tier 3 here as an architectural RFC for future evaluation. **No Tier 3 `task` issues or code changes are authorized until Paul explicitly approves a follow-up wave.**

Once Tier 1 + Tier 2 land, Arcward's remaining third-party `devDependencies` will shrink to **10** packages: `@biomejs/biome`, `@cloudflare/workers-types`, `@types/node`, `@webgpu/types`, `typescript`, `vite`, `wrangler`, plus the three test-stack packages: **`vitest`**, **`@vitest/browser`**, **`@vitest/browser-playwright`**, and **`playwright`** (`11` total). Tier 3 evaluates removing the entire Vitest + Playwright test stack in favour of Node's built-in primitives.

### 6.1 RFC Part A — Pure-TS Node Tests (`1,488` Files) → Native `node:test`

**Motivation:**
- Arcward already requires `engines.node >= 22.18` (running Node 22/24/26 with native TypeScript type-stripping, native `node:test`, native `node:assert/strict`, and native `mock` utilities). `apps/collector/scripts/csp.browser.mjs` already runs directly on `node:test` with zero Vite/Vitest bootstrap overhead.
- Running `1,488` pure-TypeScript Node test files through Vitest forces every test run through Vite's module resolver, Rolldown/oxc transform pipeline, SSR module graph, and `fsModuleCache` — even though Arcward's TypeScript sources already use explicit `.ts` import extensions and standard ESM (strictly compatible with Node's native type-stripping!).

**Proposed Migration Strategy:**
1. **Zero-dep compatibility shim (`packages/testkit/src/node-compat.ts`, ~200 LOC):** Provide thin `describe`, `it`, `test`, `beforeAll`, `afterAll`, `beforeEach`, `afterEach`, `expect`, and `vi.fn` / `vi.spyOn` / `vi.useFakeTimers` wrappers backed directly by `node:test` and `node:assert/strict`.
2. **Audit non-strippable TS syntax & Vite-only imports:** Scan the `1,488` Node tests for:
   - `import ... from 'vitest'` (mechanical rewrite or `--import` loader alias during transition).
   - Vite-specific `?raw` / `?url` / `?worker` imports (e.g. `.wgsl?raw` shaders in `packages/render` Node tests — trivially handled by a ~40-line Node `module.registerHooks()` loader in `packages/testkit/src/wgsl-loader.ts`!).
   - TypeScript `enum` / parameter properties (already rare or absent under `erasableSyntaxOnly`-friendly conventions; verify with `tsc --erasableSyntaxOnly` audit).
3. **Incremental per-package rollout:** Migrate Leaf Layer 0–3 packages first (`core`, `detmath`, `rng`, `noise`, `ringspec`, `address`, `obs`, `content`, `transport`, `tools/check`), measuring cold/warm wall-clock time and peak RSS against Vitest before migrating `worldgen`, `sim`, `render`, `web`, and `collector`.

**Expected Wins:**
- **Zero Vite/Rolldown/Vitest transform cache** (`0 B` disk, `0` files) for all `1,488` Node test files.
- **2–4× faster cold startup** per package (no Vite server/environment boot per package) and significantly lower RAM per concurrent worker process.
- Eliminates `vitest` from all pure-Node packages.

### 6.2 RFC Part B — Browser Tests (`437` Files) → Direct Chrome DevTools Protocol (CDP) WebSocket Runner

**Motivation:**
- `playwright` (`5.0 MB`) + `playwright-core` (`14 MB`) + `@vitest/browser-playwright` + `@vitest/browser` add a multi-layer wrapper (Vitest orchestrator → Vite dev server → `@vitest/browser` client iframe/WebSocket with hardcoded 60 s connect timeout that required `patchVitestBrowserClientConnectTimeout` in `packages/testkit/src/browser.ts` → Playwright Node driver subprocess → Chromium CDP).
- Every browser capability Arcward actually uses in `packages/testkit`, `tools/bench`, `tools/trace`, and `apps/collector/scripts/csp.browser.mjs` maps directly onto ~15 standard Chrome DevTools Protocol (CDP) commands over Node's built-in global **`WebSocket`** (`Node >= 22.18` — zero `ws` dependency!):
  - Launch Chromium via `child_process.spawn(chromiumPath, ['--remote-debugging-port=0', ...webgpuLaunchArgs()])` and read `DevTools listening on ws://127.0.0.1:<port>/devtools/browser/<id>` from stderr.
  - `Target.createBrowserContext` / `Target.createTarget` / `Target.attachToTarget` (clean per-test tab isolation).
  - `Page.navigate`, `Page.addScriptToEvaluateOnNewDocument`, `Page.captureScreenshot`, `Runtime.evaluate`, `Runtime.addBinding`, `Console` / `Log` / `Runtime.exceptionThrown` streams, `Emulation.setDeviceMetricsOverride`, `Input.dispatchKeyEvent` / `Input.dispatchMouseEvent`, and `Tracing.start` / `Tracing.end` + `IO.read` (for `tools/trace`).
- Pairing a ~400-line zero-dep CDP client (`packages/testkit/src/cdp-client.ts`) with Arcward's existing Vite dev server (for browser TS/WGSL serving + `ISOLATION_HEADERS`) removes `playwright`, `playwright-core`, `@vitest/browser-playwright`, and `@vitest/browser` completely while eliminating the `@vitest/browser` iframe timeout layer!

### 6.3 Open Questions & Decision Gates Before Approving Tier 3

Before opening any Tier 3 tasks in a future wave, a short spike should verify:
1. **Chromium binary provisioning on CI & macOS laptops:** Without `playwright install chromium`, how should CI and local machines locate/cache Chrome for Testing (e.g., existing `ARCWARD_CHROMIUM` env var + small zero-dep `chrome-for-testing` JSON downloader script pinned by milestone)?
2. **Test helper parity:** Percentage of the `437` `.browser.test.ts` files and `20+` `tools/bench/gpu-checks/*.ts` scripts that rely on Playwright-specific locator auto-waiting vs simple `querySelector`/`waitForFunction`/`dispatchEvent` calls.
3. **Real-world benchmark delta:** Measure cold `pnpm check --all` wall time, peak RSS, and `node_modules` size on both macOS Apple Silicon and Linux CI before committing to deleting Vitest/Playwright.

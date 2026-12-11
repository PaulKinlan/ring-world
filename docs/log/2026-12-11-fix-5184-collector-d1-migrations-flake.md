# 2026-12-11 — Fix `collector` `wrangler d1 migrations apply` `connect ETIMEDOUT` flake (#5184)

- **Tool / model:** Antigravity (`worldgen-terrain`, Gemini 4 Neon High)
- **Issue:** `#5184` (`found`, size S). Branch: `antigravity/fix-5184-collector-d1-migrations-flake`.

## Root cause

`apps/collector` has 13 `*.worker.test.ts` files (15 `startTestWorker()` calls) that previously each spawned `wrangler d1 migrations apply OBS_DB --local --persist-to <state>` concurrently under Vitest's worker pool. Every `wrangler` CLI invocation boots its own temporary Miniflare / `workerd` HTTP listener on `127.0.0.1:<ephemeral-port>` to execute the exact same 9 static `migrations/*.sql` files. Under multi-package Turbo CPU load, 15 simultaneous `wrangler` + `workerd` startups contend on CPU and local loopback sockets, intermittently tripping `connect ETIMEDOUT 127.0.0.1:<port>` (and adding ~7–12 s of wasted migration overhead to every worker test file).

## What changed

1. **`apps/collector/src/test/d1-template.ts`** (new):
   - `isTransientWranglerError(err)` + `runWithTransientRetry(fn, opts)`: retries transient local socket/startup errors (`ETIMEDOUT`, `ECONNREFUSED`, `ECONNRESET`, `EADDRINUSE`, `EPIPE`, `fetch failed`, `socket hang up`) up to 3 times with backoff (`400 ms`, `800 ms`), while failing immediately on non-transient SQL/config errors.
   - `ensureMigratedD1Template(templateRoot, applyMigrations, opts)`: coordinates lazily across Vitest worker processes (in-process single-flight `Map` + POSIX-atomic `mkdirSync` lock with stale-lock recovery + atomic `renameSync` into `state` + `ready` marker) so real `wrangler d1 migrations apply` executes **once** per Vitest run, and every other worker copies the migrated SQLite state cleanly.
2. **`apps/collector/src/test/global-setup.ts`** (new) & **`apps/collector/vitest.config.ts`**:
   - Registers a lightweight `globalSetup` that creates one per-run temp directory (`ARCWARD_COLLECTOR_D1_TEMPLATE_ROOT`, `~0.1 ms` for pure unit tests) and deletes it on Vitest exit so zero temp files remain.
3. **`apps/collector/src/test/worker.ts`**:
   - Uses `ensureMigratedD1Template` + `cpSync(templateState, state, { recursive: true })` so every test keeps its own fully isolated SQLite database copy inside its own temp dir, while real `wrangler d1 migrations apply` still runs once per Vitest run (with `NO_UPDATE_NOTIFIER=1`, `WRANGLER_SEND_METRICS=false`, and transient retry backoff).
   - Standalone callers without `ARCWARD_COLLECTOR_D1_TEMPLATE_ROOT` fall back directly to `runWithTransientRetry(() => applyLocalD1Migrations(state))`.
   - Wraps startup in `try / catch` to dispose `worker` and remove `root` if startup fails.
4. **`apps/collector/src/test/d1-template.test.ts`** (new, 4 unit tests):
   - Verifies transient vs SQL error classification, retry backoff vs fail-fast, single-execution across 5 concurrent callers + failure recovery, and cross-process lock waiting.

## Verification & measurements

- `pnpm --filter @arcward/collector lint` (`141` files): `0` errors, `0` warnings.
- `pnpm --filter @arcward/collector typecheck`: PASS.
- `pnpm --filter @arcward/collector test:node`: **`51/51` files, `353/353` tests passed in `9.43 s`** (down from ~20–57 s prior; `admin-worker.test.ts` `~16 s -> 2.72 s`, `ring-repairs.worker.test.ts` `~11 s -> 2.18 s`, `day-atlas.worker.test.ts` `~11 s -> 2.05 s`, `mcp-v3.test.ts` `~10 s -> 0.78 s`).
- Full `pnpm check` (`@arcward/collector` has zero browser tests) recorded on the PR commit.

# 2026-12-08: drop @cloudflare/vitest-pool-workers

Tool: Claude Code, model Claude Opus 5.5 (collector thread). Dependencies-only change.

- The scaffold pinned `@cloudflare/vitest-pool-workers` 0.23.0. It peers on Vitest 4, fails
  to start under the workspace's Vitest 5.1.2 ("Unexpected identifier 'file'"), and is
  deprecated in favour of `@cloudflare/vitest-plugin`.
- Nothing imports it. The collector (PR 64) tests the Worker through wrangler's local
  runtime (`unstable_startWorker`) instead.
- Removed it from the root `package.json` and the lock file. If a later task wants tests
  inside the Workers runtime, `@cloudflare/vitest-plugin` 1.10.4 (checked on npm today)
  peers on `vitest ^4.1.0 || ^5.0.0`; add it in its own dependencies PR.

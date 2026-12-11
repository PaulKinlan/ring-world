# @arcward/collector

The Cloudflare Worker: serves the game with isolation and reporting headers, stores telemetry in D1 and Analytics Engine.

- **Layer:** 7. May depend only on packages of a lower layer: `@arcward/core`.
- **Tasks:** `collector`, `deploy-pipeline`, `sourcemaps`, `admin-dashboard`, `collector-analytics-engine` (`/admin`, `docs/ops/admin.md`) (see `docs/tasks/`, and the matching GitHub issue).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Test in under 30 seconds

```
pnpm test collector
```

or, from this folder, `pnpm vitest run`.

## Run it locally

```
pnpm --filter @arcward/collector dev:fixture   # https://localhost:8787, serves fixtures/
```

This migrates the local D1 database (`.wrangler/state/v3/d1/`) and runs the Worker over
HTTPS (Chrome delivers `Reporting-Endpoints` reports only over HTTPS). This fixture is
the one local exception: the game's dev server stays on plain HTTP and endpoint reports
are tested on previews (decision `2026-12-08-local-dev-over-http`). Open `/_/dev/recent` or `/admin` to see what was stored. Stored
errors, events and reports are also printed as one JSON line each in the output.

- `src/worker.ts` is the Worker entry (`wrangler.jsonc` `main`); `src/index.ts` is the
  package API.
- Schema changes are new files in `migrations/`, named `YYYY-MM-DD-topic.sql`. Never edit
  an applied migration.
- End-to-end tests (`src/worker*.test.ts`) run the real Worker in the local runtime with
  `src/test/worker.ts`; they read the D1 file with `node:sqlite`.

## Budgets

See `@arcward/core` `budgets.ts` and plan sections 7 to 13. Record measurements in your
log file.

## Write-route rate limiting (threat model S2, #4862)

Every public write route (`/_/obs`, `/_/reports`, `/_/w/:ringKey/ops`, `/_/w/:ringKey/edits`,
`/_/w/:ringKey/echo-stones*`) and every remote MCP write tool (`place_cairn`, `place_echo_stone`,
`submit_shared_edit`) must consult both a per-identity and a per-IP limit, combining an
in-memory first filter with the Workers Rate Limiting bindings in `wrangler.jsonc`
(`RL_WORLD_WRITE_{ID,IP}`, `RL_TELEMETRY_{ID,IP}`, `RL_MCP_READ_{ID,IP}`, kept identical across
top-level production and `previews`). Keep `src/lib/rate-limit-coverage.test.ts` updated for any
new write route.

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.

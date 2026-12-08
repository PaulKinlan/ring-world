# @arcward/web

The game page: boot sequence, worker wiring, URL sync, Vite dev server.

- **Layer:** 7. May depend only on packages of a lower layer: `@arcward/core`, `@arcward/transport`, `@arcward/obs`, `@arcward/address`, `@arcward/ringspec`, `@arcward/input`, `@arcward/render`, `@arcward/sim`, `@arcward/worldgen`, `@arcward/ui`, `@arcward/audio`, `@arcward/light`.
- **Tasks:** `app-shell`, `bench-harness`, `m1-integration` (see `docs/tasks/`, and the matching GitHub issue).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Test in under 30 seconds

```
pnpm test web
```

or, from this folder, `pnpm vitest run`.

## Run it

```
pnpm dev            # http://localhost:5173/  the game, collector Worker in front
pnpm wb [pkg]       # http://localhost:5173/wb/[pkg]/  package workbenches
pnpm --filter @arcward/web build   # static files in dist/, served by the collector
```

`pnpm dev` migrates the collector's local D1 database (`apps/collector/.wrangler/state`),
then starts Vite over plain HTTP (decision `2026-12-08-local-dev-over-http`: Chrome does not
deliver `Reporting-Endpoints` reports over HTTP, so check crash and other browser reports
on a preview deploy; `ReportingObserver` still works locally). The
Cloudflare Vite plugin runs the collector Worker in front of every request, so the page,
its modules and its workers get the production headers, and telemetry lands in the local
D1 database (`/_/dev/recent`, or `pnpm logs`).

Workbenches are found, not listed: any `packages/<pkg>/workbench/<name>.html` is served at
`/wb/<pkg>/<name>.html`, and its relative imports work.

## How the page starts

`src/app.ts` `startApp` runs the boot steps, each an obs span `boot.<step>`: obs hub;
WebGPU and isolation checks; address, ring spec and the corrected address written back;
snapshots and channels; the render, sim and worldgen workers; input, resize and the
address bar sync. `first-frame` is an obs event. The worker entries in `src/workers/`
are one line each.

Parts that other wave 2 tasks are still building are stand-ins in `src/stubs/` (see its
README): swap each for the real package in the one file named there when it merges.

## Budgets

See `@arcward/core` `budgets.ts` and plan sections 7 to 13. Record measurements in your
log file.

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.

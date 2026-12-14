# 2026-12-14 — Declarative boot port wiring & `/w/` shared-worlds preload gate (`#6296`)

- **Role:** `[antigravity m4-mcp-key]`
- **Issue:** `#6296`
- **Branch:** `antigravity/perf-6296-declarative-flag-ports`

## Baseline (`origin/main@efe786283`)

- Pending baseline measurement (`pnpm --filter @arcward/web build` + preload gz breakdown).

## Plan (Disjoint Ownership)

- `apps/web/dev/flag-manifest.ts` + `apps/web/src/skeleton/virtual-flag-manifest.d.ts`: extract declarative boot port channel specifications and static `workerFlags` / `sharedWorldsRouteOnly` metadata into `BOOT_FLAG_DESCRIPTORS` so boilerplate-only flags stay in `virtual:arcward-default-flags-lazy` instead of `EAGER_DEFAULT_CONFIGURE_FLAGS`.
- `apps/web/src/skeleton/wire.ts` (+ `flag-manifest.ts` / `flags.ts` helpers): generically wire declarative boot render/sim `MessageChannel` ports and `workerFlags` via `BOOT_FLAG_DESCRIPTORS`, and pass claimed boot ports cleanly to lazy flags via `app`/wire registry instead of per-flag module state + `configure()`.
- `apps/web/src/flags/**`: remove identical `MessageChannel` + `worker.postMessage` `configure()` boilerplate from the 15 default flags (`building`, `caves-lighting`, `digging`, `echo-stones`, `ecology`, `fauna`, `lore-decoder`, `models`, `web-season-look`, `transit`, `underground-caves`, `weather`, `weather-coupled`, `world-markings`, `web-world-screen-atlas`), gate `shared-worlds` off non-`/w/` routes, and decouple eager re-exports from `ui-onboarding-and-privacy.ts`.

## Verification

- Pending Stage 1 (`pnpm check --strict --browser=none`) and Stage 2 (`pnpm check --strict`).

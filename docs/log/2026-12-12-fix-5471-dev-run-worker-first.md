# Session Log: 2026-12-12 — Fix `main-red` `#5471` (`dev/serve.test.ts` COOP/COEP headers)

## Root Cause

`PR #5430` (`b84779537`) switched `apps/collector/wrangler.jsonc` `assets.run_worker_first` from `true` to an explicit route list (`["/", "/r/*", ...]`), relying on `dist/_headers` emitted by `apps/collector/scripts/build-for-deploy.mjs` for static assets in production/preview builds. In `pnpm dev` (`apps/web/vite.config.ts` `@cloudflare/vite-plugin`), `dist/_headers` does not exist and routes like `/src/workers/render.ts`, `/wb/`, and `/wb/*.html` were no longer routed through the collector Worker's `securityHeaders()` wrapper, causing `apps/web/dev/serve.test.ts` (`3/6` tests) to receive `undefined` COOP/COEP/Reporting-Endpoints headers.

## Fix (`Closes #5471`)

- `apps/web/vite.config.ts`: In the `command === 'serve'` `cloudflare(...)` plugin `config` callback, set `assets: { ...c.assets, run_worker_first: true }` alongside `vars: { ...c.vars, ENV: 'dev' }`. This preserves `apps/collector/wrangler.jsonc`'s selective production/preview `run_worker_first` allowlist untouched while routing every Vite dev request through the collector Worker so dev responses receive full isolation and reporting headers.

## Verification

- `pnpm --filter @arcward/web exec biome check vite.config.ts`: passed (`0` errors).
- `pnpm --filter @arcward/web run typecheck`: passed (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`).
- `pnpm --filter @arcward/web exec vitest run --project node dev/serve.test.ts`: passed (`6/6` tests in `1.99 s`).
- `pnpm install --frozen-lockfile --prefer-offline && TURBO_FORCE=true pnpm check --strict --browser=none`: pending on latest commit.

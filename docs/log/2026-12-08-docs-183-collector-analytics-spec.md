# 2026-12-08 — Task spec: Workers Analytics Engine SQL API in `/admin/api` (`Refs #183`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh` / `@render-trees`)
- **Branch:** `antigravity/docs-183-collector-analytics-spec`
- **Issue:** `#183` (`Idea: Wire Production Workers Analytics Engine into /admin/api/perf`)

## Summary

- Audited `apps/collector/src/routes/obs.ts`, `apps/collector/src/routes/admin-api.ts`, `apps/collector/src/routes/admin-page.ts`, `apps/collector/src/env.ts`, `apps/collector/wrangler.jsonc`, `tools/logs/src/remote.ts`, and `docs/ops/admin.md`.
- Authored concrete `wave: 12` task spec `docs/tasks/collector-analytics-engine.md` (`docs/`-only, auto-merge OFF for Paul/planning review) defining the exact `OBS_AE` blob/double schema mapping, `_sample_interval`-weighted Analytics Engine SQL API queries for `/admin/api/{perf,counts,frames}`, strict SQL literal validation/escaping, D1 fallback when secrets/preview are used, and Worker secret provisioning steps (`AE_API_TOKEN`, `CF_ACCOUNT_ID`).

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm -s tasks`: PASS (`wave 12: collector-analytics-engine [S] (after admin-dashboard, collector, deploy-pipeline)`)
- `pnpm lint` (`biome check .`): PASS (`0` errors)

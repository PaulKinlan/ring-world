# Session Log: 2026-12-12 — Infra Wave 34 `#5448` (`infra-admin-perf-command-center`, `Refs #5421, Refs #5376`)

## What was built

Implemented the unified commit-correlated Performance Command Center across `/admin/perf`, `/admin/api/perf/center` (plus `/admin/api/perf?groupBy=...`), and `POST /_/perf-run` inside `@arcward/collector` (`Closes #5448`, `Refs #5421, Refs #5376`):

1. **`apps/collector/migrations/2026-12-12-perf-runs.sql`**:
   - Added additive `perf_runs` table storing scrubbed `/bench/phone/` and synthetic benchmark summaries (`id`, `received_at`, `build`, `source`, `device_class`, `gpu_vendor`, `gpu_arch`, `scene_id`, `quality`, `fps_p50`, `frame_p50_ms`, `frame_p95_ms`, `frame_p99_ms`, `worst_ms`, `over20_ratio`, `cold_boot_ms`, `payload_json`) and indexes on `(received_at)` and `(build, received_at)`.
2. **`apps/collector/src/routes/perf-run.ts` & `perf-run.test.ts`**:
   - Added `PERF_RUN_ENDPOINT = '/_/perf-run'` and `handlePerfRun(...)`: accepts `POST` JSON `<= 64 KiB` (`413` over limit), honors `Sec-GPC: 1` / `arcward_telemetry=off` via `hasOptedOut(request)` (`204`, zero D1 writes), rejects prototype-pollution keys (`__proto__`, `constructor`, `prototype`), NaN/negative numbers, invalid `over20Ratio`, or invalid enums (`400`), enforces `RL_TELEMETRY_ID` + `RL_TELEMETRY_IP` via `checkDualRateLimit` (`429` fail-closed before D1), scrubs `address` & free text, and inserts into `perf_runs` (`201`).
3. **`apps/collector/src/lib/analytics-sql.ts`**:
   - Added `buildPerfByBuildSql` and `queryAnalyticsPerfByBuild` with `_sample_interval` weighting grouped by `(build, gpu, thread, name)` and strict SQL literal escaping; shared query runner keeps `analytics-sql.ts` within `575` LOC (`<= 600`).
4. **`apps/collector/src/routes/admin-perf.ts` & `admin-perf.test.ts`**:
   - Implemented `buildPerfCommandCenterData(...)` aggregating Analytics Engine (when `ENV === 'prod'` with credentials on `db=prod`, falling back cleanly to D1 on preview, missing secrets, or AE errors) + D1 `hists`, `counts`, and `perf_runs` across `groupBy=build|gpu|device`, Cold-Boot Waterfall stages (`boot.*`/`nav.*`), GPU pass timings (`gpu.*` vs `GPU_PASS_BUDGETS_MS.laptop` / `FRAME_BUDGET_MS.gpu`), `quality.downshift` / `pressure.*` rates, and `> 5%` commit `frameP95Ms` regression detection.
   - Implemented `renderAdminPerfPage(...)` (`/admin/perf`) using DOM-safe `document.createElement` + `textContent` construction (zero unsafe `innerHTML`), wired behind Cloudflare Access in `admin.ts` (`404` + `X-Robots-Tag: noindex` without valid JWT outside `ENV=dev`), `/admin/api/perf/center` + `groupBy` in `admin-api.ts` (`1138` LOC preserved), link in `admin-page.ts` (`1372` LOC preserved), and `PERF_RUN_ENDPOINT` in `router.ts`.

## Verification

- `pnpm --filter @arcward/collector exec biome check --write src`: passed (`0` errors, `150` files checked).
- `pnpm --filter @arcward/collector run typecheck`: passed (`tsc --noEmit`).
- `pnpm --filter @arcward/collector run test`: passed (`57/57` test files, `415/415` tests in `16.88 s`, including `perf-run.test.ts` `5/5`, `admin-perf.test.ts` `4/4`, and live Miniflare `worker.test.ts`).
- File LOC bounds (`max-loc` safe): `admin-perf.ts` `580`, `perf-run.ts` `285`, `admin.ts` `160`, `admin-api.ts` `1138`, `admin-page.ts` `1372`, `router.ts` `463`, `analytics-sql.ts` `575`.
- `pnpm install --frozen-lockfile --prefer-offline && TURBO_FORCE=true pnpm check --strict`: pending final commit check.

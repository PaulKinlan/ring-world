# 2026-12-14 — perf/cost #6165: Route prod `span` records to Analytics Engine and skip automated/fast D1 `spans` writes

## Problem

Issue `#6165` identified that telemetry `spans` accounted for ~88% of all D1 rows written (each inserted span writes 4 D1 billed rows across the base table plus three indexes: `spans_time`, `spans_name_time`, and `spans_session_t0`). Automated/Playwright sessions and fast unsampled per-frame spans were written unconditionally to D1 in `prod`, inflating D1 write volume (~$546/mo projected at 100x).

Wait/conflict boundary: sibling issue `#6167` reads `spans` via `spans_session_t0` in `admin-api.ts` / `admin-sessions.ts`, and `#5937` owns `apps/collector/src/mcp/**`. This change stays strictly inside `apps/collector/src/routes/obs.ts` and tests without dropping indexes or changing D1 migrations.

## Design Changes (`apps/collector/src/routes/obs.ts`)

1. **Send `prod` spans to Analytics Engine (`OBS_AE`) with `hist`/`count` priority:**
   - First pass emits `hist` and `count` records into `OBS_AE` (preserving their priority up to the 250 data points per-invocation cap, with overflow spilling to D1 as before).
   - Second pass emits deferred `span` records into `OBS_AE` (`blobs: ['span', r.n, r.th, ctx.build, gpuClass(ctx.gpu), ring]`, `doubles: [r.d, r.t0]`, `indexes: [analyticsIndex(r.n)]`) up to the remaining `MAX_ANALYTICS_RECORDS = 250` budget.
   - Existing `analytics-sql.ts` queries filter `WHERE blob1 = 'hist'` / `WHERE blob1 = 'count'`, so adding `'span'` points leaves existing AE dashboards unaffected.
2. **Filter D1 `spans` writes in `prod`:**
   - **Skip automated / software-GPU sessions:** reuses the `#5921` signals (`ctx.gpu` software renderers such as SwiftShader/llvmpipe/WARP/Subzero, `User-Agent` headless markers, `obs.start.d.automated`, `perf.device.d.arch`, `render.adapter.d.isFallbackAdapter`) plus a bounded per-isolate session cache (`MAX_AUTOMATED_SESSIONS = 2048`) so follow-up span batches after `obs.start` also skip D1 `spans` (keeping `OBS_AE`, `events`, and `errors` intact). Automated `preview` batches also skip D1 `spans`.
   - **Keep diagnostic D1 `spans` for real hardware sessions:** retains only slow spans (`dur >= SLOW_SPAN_D1_MS`, `8 ms`), fast child spans overlapping an in-batch slow `frame`/`frame.*` or `loaf` window (`>= 16 ms`, preserving flame-graph context for `/admin/api/slow`), or `1 in 20` deterministically sampled sessions (`isSampledD1SpanSession`), capped at `MAX_D1_SPANS_PER_BATCH = 200` (prioritizing slow/window spans over sampled baseline spans).
   - **`dev` and non-automated `preview`:** preserve full in-order D1 `spans` writes for local tests and preview debugging.

## Verification & Measurements

- **Biome & Typecheck/Unit/Worker tests:**
  - `pnpm exec biome check --write apps/collector/src/`: `Checked 221 files in 148ms.`
  - `pnpm --filter @arcward/collector test:node`: **83/83 test files passed, 599/599 tests passed** (`28.08s`), including:
    - `src/routes/obs.test.ts` (13 tests): covers `prod` AE span ingestion, `hist`/`count` priority over `span` at the 250-point limit, automated & software-GPU D1 skip (including `obs.start` follow-up session tracking in `handleObs`), slow-frame window child span retention, `MAX_D1_SPANS_PER_BATCH = 200` cap, and mixed-traffic reduction `>= 85%`.
    - `src/worker-prod.test.ts` (3 tests): verifies live `workerd` `prod` `POST /_/obs` writes slow/sampled spans to SQLite D1 while skipping fast unsampled and automated spans (keeping `events` rows intact).
- **Synthetic 100-session mixed-workload measurement** (40 automated + 60 hardware sessions, 20 spans/session = `2,000` spans total; `1` slow frame every 25th session):
  - `OBS_AE` span points emitted: **`2,000` / `2,000`** (100% span observability preserved in AE).
  - D1 `spans` rows inserted: **`62` / `2,000`** (`3` sampled real sessions + `2` unsampled slow spans; `96.90%` span write reduction).
  - Billed D1 rows written for `spans` (`4` rows/span including 3 indexes): **`8,000` -> `248`** (**`96.90%` reduction**, comfortably clearing the `>= 85%` target).

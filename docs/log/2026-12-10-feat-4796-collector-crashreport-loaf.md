# Log: #4796 Collector Support for `window.crashReport` Tags & Extended LoAF Attribution

- **Date:** 2026-12-10
- **Agent:** Antigravity (`gemini-flash-next`, swarm worker `render-sky`)
- **Branch:** `antigravity/feat-4796-collector-crashreport-loaf`
- **Issue:** Refs `#4796` (collector ingestion & `/admin/api` summary/queries; 100% disjoint from `apps/collector/src/headers.ts`)

## Summary of Changes

Added bounded validation, scrubbing, overflow preservation, and `/admin/api/*` surfacing for Chrome's `window.crashReport` Reporting API metadata and extended `long-animation-frame` (`loaf`) style/forced-style/script attribution:

1. **`apps/collector/src/lib/crash-loaf.ts` & `apps/collector/src/lib/privacy.ts`:**
   - `extractCrashReportTags(body)`: normalizes `body.crash_report_api` and `body.crash_report` (supporting both JSON objects and serialized JSON strings), capping to `32` keys matching `/^[A-Za-z][A-Za-z0-9._-]{0,63}$/`, excluding prototype-polluting keys (`__proto__`, `constructor`, `prototype`), stripping control chars, and scrubbing email/query values up to `128` chars.
   - `scrubCrashReportBody(body, maxBytes)`: scrubs `reports.body` via `scrubJsonValue`, normalizes stringified `crash_report_api`/`crash_report` into structured JSON, and preserves `{ reason, is_top_level, page_visibility, crash_report_api, truncated: true }` if an oversized stack exceeds the `16 KB` `body_json` limit (retaining `{"truncated":true}` for unstructured payloads).
   - `extractLoafDetails(data)` & `compactOversizedLoafEvent(scrubbed, maxBytes)`: extracts bounded `styleDuration`, `forcedStyleDuration`, `blockingDuration`, `scriptSource`, `invoker`, and up to `8` normalized `scripts` entries; trims excessive script arrays on oversized `loaf` events (> `4096` B) so `styleDuration` / `forcedStyleDuration` / top scripts survive compaction.
   - `privacy.ts`: updated `scrubJsonValue` URL-key regex to also redact non-HTTP(S) scheme values (`chrome-extension://`, `data:`, etc.) on `scriptSource` and `src` keys while keeping relative asset URLs (`/assets/...`) intact.
2. **`apps/collector/src/routes/reports.ts` & `apps/collector/src/routes/obs.ts`:**
   - Wired `scrubCrashReportBody` in `POST /_/reports` and `compactOversizedLoafEvent` compaction in `POST /_/obs` (`main.loaf.style` / `main.loaf.forcedStyle` histograms already pass `checkBatch` and persist to D1 / Analytics Engine).
3. **`apps/collector/src/routes/admin-api.ts`:**
   - `GET /admin/api/reports`: attaches `crashReport` tag map when present and supports parameterized `?tag=key` / `?tag=key:value` filtering (strictly validated key pattern, SQL bound JSON paths).
   - `GET /admin/api/slow`: surfaces `styleDuration`, `forcedStyleDuration`, `blockingDuration`, `scriptSource`, `invoker`, and `scripts` directly on `kind: 'loaf'` entries alongside `data`.
   - `GET /admin/api/summary`: adds bounded (newest `500` rows) `crashReportsWithTags`, `crashTags` breakdown, and `loafSummary` (`count`, `maxMs`, `avgStyleDuration`, `maxStyleDuration`, `avgForcedStyleDuration`, `maxForcedStyleDuration`, `histograms` for `main.loaf*`, and `topScripts`).
4. **Tests:**
   - Added `apps/collector/src/lib/crash-loaf.test.ts` and new test cases in `apps/collector/src/routes/reports.test.ts`, `apps/collector/src/routes/obs.test.ts`, and live `workerd` + D1 E2E coverage in `apps/collector/src/admin-worker.test.ts`.

## Verification

- `pnpm --filter @arcward/collector exec vitest run src/lib/crash-loaf.test.ts src/routes/reports.test.ts src/routes/obs.test.ts --repeats 5`: `3/3` files, `17/17` tests × 5 passed (`0` flakes).
- `pnpm --filter @arcward/collector test`: `38/38` files, `297/297` tests passed (`9.49 s`, incl. `admin-worker.test.ts` `22/22` live `workerd` + D1 E2E).
- Final `pnpm install --frozen-lockfile --prefer-offline && pnpm check --browser=none`: run on final committed SHA with `0` Chromium / `0` GPU touched.

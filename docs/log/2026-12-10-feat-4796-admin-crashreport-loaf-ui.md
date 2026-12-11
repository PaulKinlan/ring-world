# 2026-12-10 — Companion `/admin` HTML Dashboard View for `window.crashReport` Tags & LoAF Attribution (`Refs #4796`)

- **Tool / Model:** Antigravity (`gemini-pro`)
- **Branch / PR:** `antigravity/feat-4796-admin-crashreport-loaf-ui` (`Refs #4796`)
- **Depends on:** `PR #4815` (`41ad3c5f2`, merged on `origin/main`)

## Changes

- `apps/collector/src/routes/admin-page.ts`:
  - Exported pure validation and flattening helpers `isValidCrashTagKey`, `buildCrashTagFilterHref`, and `buildCrashTagRows` (rejecting `__proto__`, `constructor`, `prototype`, invalid keys, and overlong tag values; sorting rows by count descending then key/value ascending).
  - Updated `views.summary` (`/admin#summary`) to surface `crashReportsWithTags` (KPI tile + heading), a sorted `window.crashReport tags` table (`crashTags`) with clickable `?tag=<key>` and `?tag=<key>:<value>` filter links into `/admin#reports`, and `loafSummary` (`count`, `maxMs`, `avgStyleDuration`, `maxStyleDuration`, `avgForcedStyleDuration`, `maxForcedStyleDuration`, `histograms`, and `topScripts`).
  - Updated `views.reports` (`/admin#reports`) to accept and preserve `?tag=`, render a tag filter bar (`data-reports-tag-filter`, `Filter tag`, `Clear tag`), pass `tag` to `/admin/api/reports`, and render clickable `Crash tags` pills per row via `textContent`/safe DOM attributes (zero `innerHTML`).
  - Updated `views.perf` (`/admin#perf`) to surface LoAF `Style / Forced` durations and `Script / Invoker` attribution (`scriptSource`, `invoker`, `scripts`) on `slow.frames`.
  - Updated `@media (forced-colors: active)` rules for `.tag-chip` (`LinkText` + `Canvas`/`CanvasText`) and `.filter-banner`.
- `apps/collector/src/routes/admin-page.test.ts`:
  - Expanded HTML/a11y/XSS assertions, added direct unit tests for `isValidCrashTagKey`, `buildCrashTagFilterHref`, and `buildCrashTagRows`, and added a Node VM execution test running the generated `<script type="module">` against mock `/admin/api/{summary,reports,frames,slow,spans}` payloads across `#summary`, `#reports?tag=...`, and `#perf`.

## Checks Run

- `pnpm --filter @arcward/collector exec vitest run src/routes/admin-page.test.ts --repeats 5`: passed (`8/8` tests × 5 in `428 ms`, zero flakes).
- `pnpm --filter @arcward/collector lint`: passed (`109` files).
- `pnpm --filter @arcward/collector typecheck`: passed.
- `pnpm --filter @arcward/collector test`: passed (`38/38` files, `304/304` tests in `7.22 s`, including live `workerd` + D1 suites).
- Uncached `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on `f7807a17b` (post-`957d75bab` rebase): passed in `13 s` (`0` cached: `19/19` repo checks in `3.0 s` + `5/5` turbo tasks in `9.087 s`, `38/38` files / `304/304` collector tests in `8.18 s`, `@arcward/web:build` in `3.88 s`, collector dry-run build in `1.6 s`).


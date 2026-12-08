# 2026-12-08: collector Worker (task `collector`, issue #13)

Tool: Claude Code, model Claude Opus 5.5. Branch `claude/collector-1208`.

## What I did

Built `apps/collector`, the Worker of plan section 10.

- `wrangler.jsonc`: assets from `../web/dist` with `run_worker_first: true` and
  `not_found_handling: "single-page-application"` (option names checked against the
  Cloudflare static assets docs); D1 `OBS_DB` (`arcward_obs`), Analytics Engine `OBS_AE`;
  vars `ISOLATION_MODE` and `ENV`; environments `preview` (own database
  `arcward_obs_preview`, own dataset) and `production` (`ENV=prod`). Ids are
  placeholders for `deploy-pipeline`. Nothing was deployed.
- `src/worker.ts` is the Worker entry. A Workers module may export only handlers, so
  the package API (`src/index.ts`) re-exports from `router.ts` and `headers.ts` instead.
- `src/headers.ts`: one function adds COOP, COEP (both with `report-to="default"`),
  CORP, `Reporting-Endpoints`, `Document-Policy: include-js-call-stacks-in-crash-reports`
  (name checked against the WICG Crash Reporting spec) and `Vary: Cookie, Sec-GPC` to
  every response, including assets, 404s and errors. `ISOLATION_MODE=report-only`
  sends the `-Report-Only` forms. Opt-out (cookie `arcward_telemetry=off` or
  `Sec-GPC: 1`) leaves out `Reporting-Endpoints`, `Document-Policy` and every
  `report-to`, and keeps isolation.
- Routes: `POST /_/reports` (`application/reports+json`), `POST /_/obs` (`ObsBatch`),
  `GET /_/health` (`?db=1` checks D1), `GET /_/dev/recent` (dev only: HTML list of recent
  errors, crashes, other reports, slow histograms and spans).
- `migrations/2026-12-08-initial.sql`: `reports`, `errors`, `events`, `spans`, `hists`,
  `counts`, with the indexes the task lists.
- Validation and limits: 64 KB per request (checked while streaming, not only from
  Content-Length), hand-written `ObsBatch` schema check (no new dependency), at most
  2000 records, per-session token bucket (20 burst, 1 per 5 s; per isolate, see below).
- Privacy (docs/design/32): no IP read or stored; user agent reduced to browser and
  major version; report URLs lose query and fragment and the ring name in `/r/<ring>`
  and `/w/<ring>` becomes `~<sha256 prefix>`; error messages and report bodies have
  emails and query strings blanked.
- Errors are grouped by fingerprint: SHA-256 of the message with numbers and quoted
  values blanked, plus the top 3 frames as `function@path` with line, column and
  Vite content hashes removed. Same error on a new build keeps its fingerprint.
- `ENV=prod`: `hist` and `count` go to Analytics Engine (blobs kind, name, thread,
  build, gpu class, ring class; index name); everything else to D1. Dev and preview:
  all to D1.
- In dev, stored errors, events and reports are also printed as one JSON line each
  (`{"arcward":"errors",...}`) in the `wrangler dev` output.
- `fixtures/index.html`: a page that shows `crossOriginIsolated`, triggers a
  deprecation, posts an obs batch, and sets or clears the opt-out cookie.
- Package scripts `db:migrate:local` and `dev:fixture`. A package `turbo.json` adds
  `migrations/**` and `wrangler.jsonc` to the test inputs so the cache sees them.

## Tests

44 tests, about 4 s: `pnpm test collector`.

- Unit (Node): headers, opt-out, user agent classes, URL and text scrubbing,
  fingerprints, batch and report validation, rate limiter, prod/dev record routing.
- End to end: the real Worker with the real `wrangler.jsonc` in the local Workers
  runtime (`unstable_startWorker` from wrangler), a temporary assets folder, and a fresh
  local D1 migrated with `wrangler d1 migrations apply --local`. Tests read the D1
  SQLite file directly with `node:sqlite`, as `pnpm logs` will. Covers: every response
  has all headers (`/`, an asset, `/r/anything/deep`, `/w/<ring>`, health, 404);
  `/r/...` serves `index.html`; opt-out by cookie and GPC; crash, deprecation,
  intervention, COEP and COOP reports stored (shapes from the specs); malformed,
  wrong-type and oversized deliveries rejected; obs records of every kind stored;
  fingerprint grouping; rate limit; opted-out batches dropped; dev page; `ENV=prod`
  keeps hist and count out of D1, hides the dev page; report-only headers.

The task asked for `@cloudflare/vitest-pool-workers`. The pinned 0.23.0 supports Vitest 4
only and fails to start under the repo's Vitest 5 (and the package is deprecated in
favour of `@cloudflare/vitest-plugin`). Rather than a dependency PR, the tests run the
Worker through wrangler's own local runtime, which needs no new dependency.

## Manual check (Chromium 143, headless, Playwright)

- `curl -I` on `/` and `/r/some/where` (with and without the opt-out cookie): all
  headers present; with the cookie, no `Reporting-Endpoints`, `Document-Policy` or
  `report-to`, isolation kept.
- `crossOriginIsolated === true` and `SharedArrayBuffer` present on the fixture page.
- Deprecation (`XMLHttpRequestSynchronousInNonWorkerOutsideBeforeUnload`) and a
  permissions-policy violation (unload) reached `/_/reports` and were stored in the
  local D1; obs batch from the page stored in `errors` and `events`; both visible on
  `/_/dev/recent`.
- **Finding:** over `http://127.0.0.1` Chrome never uploaded reports (CDP showed them
  cycling Queued and Pending). Over `https://127.0.0.1` (`--local-protocol https`) they
  arrived in under a second with `--short-reporting-delay`. So `dev:fixture` uses HTTPS,
  and I proposed decision `2026-12-08-local-dev-over-https.md` for `app-shell`.
- Opt-out: after setting the cookie and reloading, the response had no
  `Reporting-Endpoints`, the page stayed isolated, and no report reached the Worker.
  `ReportingObserver` in the page still sees reports, so `obs` must honour the setting
  itself (it does, per plan section 10).
- The headless user agent says `HeadlessChrome/143`; the class parser handles it.

## Left unfinished, notes for other tasks

- Ring name in report URLs is a hash, not the ring seed: switch to the seed when
  `ringspec` can be used here (layer rules allow only `core` now), or when the client
  puts `seed:<hex>` addresses in page URLs it sends.
- Report rows have no `build` or `session`: browsers send neither. The obs hub could
  forward `ReportingObserver` reports as `report.<type>` events (obs-client's proposed
  decision), which carry both.
- Ring class for Analytics Engine blobs is empty: `ObsContext` has no ring class field.
  A `contract` change could add it.
- Rate limit is per isolate. A global limit would need the Rate Limiting binding.
- `compatibility_date` is `2026-08-15`, the newest the pinned local runtime accepts.
- Stack resolution (`sourcemaps`), deploys (`deploy-pipeline`), `pnpm logs`
  (`logs-cli`) and the game's dev server (`app-shell`) are other tasks. The local D1
  file for `dev:fixture` is under `apps/collector/.wrangler/state/v3/d1/`.

## Review fixes (Copilot review on PR 64)

- URLs inside error messages, stacks and report bodies get the same ring-name hashing
  as page URLs, keeping `:line:column` (`scrubFreeText`).
- The obs context address is reduced once per batch before any row is built:
  `seed:<hex>/...` kept up to any query; `/r/<ring>` and `/w/<ring>` hashed; anything else
  hashed whole (`scrubAddress`). Errors use the reduced address too.
- Report bodies are scrubbed recursively; URL-named fields that do not parse as URLs are
  scrubbed as text.
- Analytics Engine: a Worker invocation may write at most 250 data points, so in `prod`
  `hist` and `count` records past 250 in one batch are stored in D1 (`hists`, `counts`)
  instead; no batch is rejected for it (Paul: collect the data so we can keep improving).
  Index names over 96 UTF-8 bytes are replaced by a hash (the name stays in the blobs).
- URLs in free text are replaced in one pass, so a URL that prefixes another cannot
  leave part of the longer one behind (second Copilot review, PR 78).
- Event data over 4 KB is stored as a valid `{"truncated":true,...}` marker instead of
  cut JSON.
- 51 tests now.

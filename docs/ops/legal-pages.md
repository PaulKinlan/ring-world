# Privacy and terms pages

Task `launch-privacy-and-terms` (#5899). Two plain static pages:

| URL | File |
| --- | --- |
| `/legal/privacy` | `apps/web/public/legal/privacy/index.html` |
| `/legal/terms` | `apps/web/public/legal/terms/index.html` |
| (style for both) | `apps/web/public/legal/legal.css` |

- **Served by the Worker**, like `/changelog`: the paths are in `run_worker_first`
  (`apps/collector/wrangler.jsonc`) and `PUBLIC_HTML_PAGES` (`apps/collector/src/router.ts`),
  so they get the same isolation headers and enforced CSP as every page. The pages have no
  script and no inline style, so the CSP needs no exception. `apps/collector/src/legal-pages.test.ts`
  checks both.
- **Linked from** the Help dialog footer and the Options dialog footer (`packages/ui`).
- **Browser storage table** on the privacy page is generated from `SAVE_SPECS`
  (`apps/web/src/save-registry/stores.ts`) between the `save-specs:start` and `save-specs:end`
  markers. When a store is added, `legal-privacy.test.ts` fails; regenerate with
  `pnpm --filter @arcward/web exec vitest run -u --project node src/save-registry/legal-privacy.test.ts`.
- **Placeholders**: `[OPERATOR NAME]` and `[CONTACT ADDRESS]` are left for Paul, shown as
  highlighted marks on the page. Never put a personal email address in the repo; the test
  fails on any email address or `mailto:` link.
- **Changing the text**: edit the HTML, update the "last changed" date at the top of the page.
  Paul approves text changes. A lawyer's review is Paul's call (out of scope here).
- **Facts the privacy page depends on** (change the page if these change): telemetry contents and
  retention (design 32), the opt-out cookie `arcward_telemetry` and `Sec-GPC`
  (`apps/collector/src/headers.ts`), the anonymous `arcward_id` cookie lasting a year
  (`apps/collector/src/day-atlas/identity.ts`), what shared worlds and push reminders store
  (`apps/collector/migrations/`). The 30-day telemetry purge is not built yet: #5917.

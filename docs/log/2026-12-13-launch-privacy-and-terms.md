# launch-privacy-and-terms (#5899)

Claude Code (Claude), 2026-12-13. PR #5915, stays open until Paul approves the text.

## What was done

- Drafted `/legal/privacy` and `/legal/terms` as static HTML with one shared external
  stylesheet (no script, no inline style). Plain words, short. Operator name and contact are
  highlighted placeholders.
- Privacy covers: what telemetry is sent and why (design 32, decision
  `2026-12-08-telemetry-on-by-default`), what is never sent, IP addresses, the opt-out (Options
  "Diagnostics Telemetry", the `arcward_telemetry=off` cookie, Global Privacy Control), every
  browser store (generated from `SAVE_SPECS`, 77 stores), what shared worlds store (anonymous
  `arcward_id`, edits, recordings and notes, reports, push reminders), retention, who can see
  data, and how to ask for deletion.
- Terms cover: free and in development, worlds generated and able to change before generator
  freeze, saves live in the browser, acceptable use in shared worlds, player content licence and
  removal, no warranty.
- Served through the Worker with page headers and enforced CSP (router `PUBLIC_HTML_PAGES`,
  `run_worker_first`), linked from the Help and Options footers.

## Outside `owns`

The task's own steps need small additive edits outside `owns`: `apps/collector/src/router.ts`
and `wrangler.jsonc` (four paths each, as `/changelog` does), `early-hints.test.ts` (the same
paths), `packages/ui` Help and Options footers and their tests (two links each), and
`apps/web/src/save-registry/legal-privacy.test.ts` (the generator, which must import
`SAVE_SPECS`).

## Findings

- Design 32 promises 30-day retention for raw telemetry but nothing purges it: filed #5917.

## Checks

- `legal-pages.test.ts`, `early-hints.test.ts`, `router.test.ts`, Help and Options panel tests,
  `legal-privacy.test.ts`: pass.
- Both pages loaded in Chromium behind the production CSP and COEP with no console errors;
  screenshots in the project files (`legal-pages/`).

## Update

- Paul gave the operator name (Paul Kinlan) and contact (`paul@arcward.app`), 2026-12-13 23:38 UTC. Placeholders replaced; the test now allows only that address. Inbound mail for that address is a separate piece of work.

## Text approved

- Paul approved the text on 2026-12-14 09:22 UTC (decision card) and asked for the label change to merge on 2026-12-21. Removed "Draft" from both pages.

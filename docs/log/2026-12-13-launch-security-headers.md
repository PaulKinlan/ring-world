# 2026-12-13 launch-security-headers (#5897)

Tool: Claude Code (Opus 5.5), project thread "Add launch security headers". PR #5912.

## What I did

- `apps/collector/src/headers.ts`: a full `Permissions-Policy` (19 features granted to
  `self`, 27 denied) built from two exported lists, and a
  `Content-Security-Policy-Report-Only: require-trusted-types-for 'script'; trusted-types
  arcward default; report-to default` on every document while telemetry is on (production,
  previews and dev). Left out when telemetry is off: there would be nowhere to report.
- `apps/collector/src/headers-launch.test.ts`: pins both values, checks no feature is
  both granted and denied, that the spec's deny list is denied, and that every name is in
  a snapshot of names Chromium recognizes.
- `docs/ops/security-headers.md`: every header, its value, each feature and why, and the
  plan to move Trusted Types to enforce.
- Outside `owns`, needed to keep `pnpm check` green (said in the PR):
  `apps/collector/src/headers.test.ts` and `worker.test.ts` assertions that pinned the old
  `compute-pressure=(self)` value; `apps/collector/scripts/csp.browser.mjs` now ignores
  report-only violations (it guards the enforced CSP).
- Issues filed: #5918 (the sinks that report, by owner), #5919 (`pnpm dev` proxy copies the
  old headers).

## Measurements

All with the production bundle (`pnpm --filter @arcward/web build`) served through the real
Worker (`unstable_startWorker`, `ENV=prod`), Chromium 158.0.8127.88 headless, software GPU.

**Which feature names Chromium knows.** A page served with a candidate header, reading
console messages and `document.featurePolicy.features()`. Unrecognized: `bluetooth`,
`web-share`, `attribution-reporting`, `run-ad-auction`, `join-ad-interest-group`,
`private-aggregation`, `shared-storage`, `shared-storage-select-url`, `direct-sockets`,
`smart-card`, `ambient-light-sensor`, `autofill`. Origin-trial only: `writer`, `rewriter`.
None of those is in the header. The game boots with zero Permissions-Policy console
messages.

**Trusted Types reports, default flags.** `securitypolicyviolation` listener from page start:

| Page | Reports per load | Sinks |
| --- | --- | --- |
| `/` | 9 | `new Worker` x7 (boot-shell, boot-features, start-view, default boot barrel), `serviceWorker.register` x1, speculation-rules `script.textContent` x1 |
| `/day/today` | 9 | the same |
| `/changelog`, `/benchmarks` | 0 | |

None after boot: 0 in the 20 s that followed on `/`, including 21 key presses and 40 button
clicks. A probe `div.innerHTML = …` from the console did report (5 of 5), so HTML sinks
are being watched; the game just has none on these paths (#5106 removed them). Chrome logs
each one at console level `info` ("The policy is report-only, so the violation has been
logged"), not as an error. Measurement script was a throwaway and is not committed.

**Collector browser test** (`pnpm --filter @arcward/collector test:browser`): failed with 6
report-only Trusted Types violations before the `disposition === 'report'` filter, passed
after.

## Not done here

- The branch preview check (`curl -sI` and loading the game): see the PR for the result.
- Moving Trusted Types to enforce: after #5918 and a week of clean reports (follow-up task).
- Ticking the launch checklist item: the checklist is owned by the launch-readiness task;
  it can link `docs/ops/security-headers.md`.

# Hosted build brain (#7200)

Fleet implementer. WC2(b) accepted. Implementing the POST handlers within
`apps/collector/src/build-brain/`. Worker mounting, migration and binding work
requires files outside this task; tracked in #7352.

## Handler and web handoff

- `handleBuildBrain(request, env)` accepts same-origin JSON POSTs with the
  signed identity cookie, not delegated credentials. Use `?flags=sidekick-build`
  on both routes after resolving the sidekick flags. Without the Worker secret
  `BUILD_BRAIN_API_KEY` the service stays unavailable.
- `/_/sidekick/build/warm`: `{ownerId, sidekick}` with the server player id and
  its `:1` slot. Returns the usage object. `/_/sidekick/build` also requires
  `taskId`, `command` and `card` (the aliased context builder string). Optional
  `captures` are up to two inline WebP data URLs for a selected-build fix on a
  solo `/r/` page. Missing or shared referrers fail closed. Referrer is a browser
  safeguard, not proof of image provenance: never capture on shared worlds.
- Read NDJSON `BuildStep` lines followed by `{kind:'usage', inputTokens,
  outputTokens, cachedTokens, costMicros, day, jobs, jobCap, dailyMicros,
  capMicros, skipped}`. Costs in millionths of USD. A midstream failure ends
  with `{kind:'error',error:'provider_error'}`. Never run script text here.
- Initial limits: 20 calls and $0.50 per UTC player-day including warm calls.
  One conditional D1 upsert reserves uncached input plus maximum output before
  fetch; settlement refunds the difference, including cached-token discounts.
  Pending or interrupted requests count at their reservation. No prompt or
  image columns. Provider storage disabled, fixed cache prefix shared with warm;
  verify provider retention settings and pinned rates before provisioning.

## Verification

Red first (missing handler). Six focused collector tests passed against the
real signed cookie flow and in-memory SQLite, with fetch replacing the paid
provider. Sample lamp arrived before the receipt; two bad lines skipped;
1,500 input (1,024 cached) and 100 output tokens settled at 2,264 microdollars.
Exactly one of two racing callers took slot 20. Covered the cost ceiling,
owner, card, solo refinement, interrupted responses and cancellation. No
live paid request or production migration; preview route testing awaits #7352.

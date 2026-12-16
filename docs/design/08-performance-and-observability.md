# 08. Performance and observability

Requirement from Paul (decision `2026-12-07-performance-observability`): performance
is a standing priority. The game has performance tracing and reporting, deep
observability, and crash and error reporting, including the browser's Reporting API.
In development everything logs locally. In production it is part of the Cloudflare
deployment.

## Performance is a feature with a budget

Every frame has 16.6 ms at 60 frames per second. The budget is divided up front and
each module owns its share. Starting figures, to be corrected by the prototype:

| Part | Budget per frame |
| --- | --- |
| Simulation step | 2 ms |
| Render preparation on the CPU (culling, level of detail, uploads) | 3 ms |
| GPU time, all passes | 8 ms |
| UI | 1 ms |
| Headroom | 2.6 ms |

Other budgets: nothing blocks the main thread for more than 50 ms, ever; first view in
under 5 seconds; a stated memory ceiling for GPU and for JavaScript per quality level.

Rules:

- A change that breaks a budget is a bug, treated like a failing test.
- Rendering, simulation and world generation run in workers (14). The main thread
  only does input and UI, and has its own per-frame budget.
- No allocation in per-frame code paths. Typed arrays and pools, not objects.
- Measure before optimising, and keep the measurement in the codebase afterwards.

## One instrumentation layer: `obs`

All telemetry goes through one small module, `obs`, which every other module may use.
Nothing else calls `console`, `performance` or `fetch` for telemetry directly.

```
obs.span(name, fn)      time a piece of work (nests; works across workers)
obs.count(name, n)      counters and gauges: chunks loaded, draw calls, bytes
obs.event(name, data)   something notable happened: ring loaded, quality changed
obs.error(err, context) anything that went wrong
```

Every record carries the same context automatically: build id, generator version,
**the world address** (07), quality level, GPU class, and an anonymous session id.
The session's `obs.start` records coarse browser family/major and platform, logical
core count and automation signals, not the raw user agent. For field budgets,
separate automated and unclassified sessions from player samples as described in
[the admin guide](../ops/admin.md).
Because the address fully determines the world, any error or slow frame can be
reproduced by opening the link it came from.

`obs` is designed to cost almost nothing when a sink is not listening, and spans in
per-frame code are sampled.

## What is collected

| Source | What it gives |
| --- | --- |
| `obs.span` on frame phases | CPU time per phase per frame, as percentiles |
| WebGPU timestamp queries | GPU time per render pass (where the device supports it) |
| `PerformanceObserver` | Long animation frames with script attribution, long tasks, input delay, load timings, resource timings |
| Worker queues | Generation time per chunk, queue depth, time from request to visible |
| Memory | JS heap where measurable, and our own count of GPU buffers and textures |
| WebGPU errors | Validation and out-of-memory errors, uncaptured errors, device lost with its reason |
| `error` and `unhandledrejection` | Script errors on the page and in every worker, with stack traces mapped back to source |
| `ReportingObserver` | Browser-generated reports seen by the page: deprecations, interventions, policy violations |
| `Reporting-Endpoints` header | Reports the page cannot see for itself, sent by the browser directly: above all tab crashes (including out of memory), which by nature happen after our code has stopped |
| Adapter info | GPU vendor and class, so results are grouped by hardware |

Note on crashes: a page cannot observe its own crash, so `ReportingObserver` alone is
not enough. The browser delivers crash reports out of band to the endpoint named in
the `Reporting-Endpoints` response header. Both paths are used and both arrive at the
same collector.

## Where it goes

`obs` writes to sinks. Which sinks are active depends on the build.

**Development (local):**

- Console, with grouping, for a person watching.
- An in-game overlay: frame time graph, per-phase and per-pass bars, chunk queues, memory, recent errors.
- User Timing marks and measures on custom tracks, so the browser's Performance panel
  shows our spans alongside its own data.
- **The same collector, run locally.** The dev server runs the real collector Worker
  on the local machine (Cloudflare's local runtime), and sends the same
  `Reporting-Endpoints` header as production, pointing at itself. So in local testing
  the browser delivers Reporting API reports (crashes, deprecations, interventions,
  policy violations) exactly as it will in production, and `ReportingObserver` and
  `obs` batches arrive at the same place.
- **Stored locally in a database and a log.** The local collector writes every record
  to a local SQLite database (the local form of D1, so the schema and queries are the
  ones production uses) and also appends it to `.logs/` as JSON lines. People and
  agents can query the database or read the log to see what happened in a browser run
  without looking at the screen. Neither is committed.
- A small local page lists recent errors, crashes and slow frames from that database.

Two practical notes for local reporting: browsers batch Reporting API reports and can
take up to a minute to deliver them (Chrome has a flag to shorten this for testing),
and they only deliver to secure endpoints, so if `localhost` over plain HTTP is not
accepted the dev server uses a local HTTPS certificate.

**Production (Cloudflare):**

- Batches are sent with `sendBeacon` to a collector route on the same Worker that serves the game.
- The Worker sets the `Reporting-Endpoints` header to its own collector route, and the cross-origin isolation headers (14), whose violation reports arrive at the same route.
- Numeric data goes to Workers Analytics Engine for querying by build, GPU class, ring class and so on.
- Error, crash and browser report payloads go to D1 with their context, grouped by fingerprint (large attachments to R2).
- Source maps are uploaded at deploy and never served to the public; stacks are resolved in the collector.
- Sampling keeps cost and volume bounded: all errors, a fraction of performance sessions.

The collector is part of the repo and deploys with the game, so every preview
deployment has working observability too.

## Reporting

- **Per pull request:** a short performance report (bundle size change, benchmark
  result against `main`) posted by CI. See 09 for how this stays fast.
- **Benchmark scenes:** a fixed list of world addresses and scripted camera paths.
  The same scenes are used locally, in CI and when comparing builds.
- **Field dashboard:** frame time percentiles, load time, error and crash rates, by
  build and hardware class. Built when there are players to measure.
- **Regression alerts:** a new build whose field numbers are worse than the last is flagged.

Honest limit: CI machines usually have no real GPU, so CI can catch CPU, size and
logic regressions reliably, and GPU regressions only roughly. Real GPU numbers come
from local runs and from the field.

## Privacy

The repo and game are public. Telemetry carries no personal data: no names, no
addresses, no stored IP addresses, and the session id is random per visit. This is
stated in the game, and telemetry can be turned off.

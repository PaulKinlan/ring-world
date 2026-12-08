# 2026-12-08: obs-client (Claude, Opus 5.5)

Task `obs-client`, issue #17. Built `@arcward/obs`: the per-thread recorder, the
main-thread hub, sinks (console, User Timing, network), the telemetry switch, and WebGPU
error hooks. Usage is in `packages/obs/README.md`; record meanings are proposed in
decision `2026-12-08-obs-record-semantics`.

## What is tested

- Node: histogram percentiles within one bucket (8%) on three distributions; batches
  split at 64 KB with every body under the limit, order kept, oversized errors shrunk
  not lost; spans, sampling 1 in N frames, errors unsampled and flushed at once, counts,
  histograms, port delivery, capacity drop counting; scrubbing; the switch (query,
  cookie, GPC); network sink grouping by context, keepalive and beacon.
- Chromium (headless, isolated): a worker's thrown error and unhandled rejection arrive
  at the hub tagged `gen3`; a synchronous XHR produces a `report.deprecation` event via
  `ReportingObserver`; a page error reaches a network batch with the updated, seed-only
  context, and a typed ring name in the context is scrubbed; telemetry off sends
  nothing; a WebGPU validation error inside `gpuErrorScope` is reported and
  `device.destroy()` gives a `gpu.destroyed` event (software WebGPU).

## Bench (Node 22.23, 4-core cloud container, best of 5)

| Call | Cost |
| --- | --- |
| `obs.span` with nothing listening (budget 50 ns) | 10 ns, including the call to `fn` |
| `begin`/`end` pair, listening, unsampled frame | 4.8 ns |
| `begin`/`end` pair, listening, sampled frame | 62 ns |
| `Hist.add` | 11 ns |

Allocation: measured with `--expose-gc` and `heapUsed` after warm-up. `Hist.add` over
1e6 calls shows between 3 KB and 0.5 MB of heap growth across runs, under one byte
per call, so no per-call allocation (the spread is V8 compiler and GC noise). `begin`/`end` allocates about 32 bytes per pair, and all of
it is Node's `performance.now()` boxing its result (a bare loop of `performance.now()`
into a `Float64Array` allocates the same 16 bytes per call). Our code allocates nothing.
Not checked in Chrome, where `performance.now()` may take V8's fast path.

## Choices made (proposed in the decision record)

- Times are epoch milliseconds so threads line up. `obs.frame()` added for per-frame
  span sampling. Counts are sums per 1 s flush. Context address is the seed form.
- Workers send whenever they have a port; they do not learn whether telemetry is off,
  because the init messages in `core` carry no such field. The hub then drops it at the
  sinks. Cost is one `postMessage` per second per worker. A `contract` PR can add the
  flag if that matters.
- Long animation frame events are capped at 20 a minute; the `main.loaf` histogram
  counts all of them.

## Not done

- The first-run notice and settings screen are UI tasks; obs gives them
  `telemetryEnabled`, `setTelemetry` (returns that a reload is needed) and
  `applyTelemetryQuery`.
- Checking that Chrome's User Timing track `detail` shape shows as expected in the
  Performance panel needs a person with DevTools.

## Review fixes (Copilot review on PR 54)

- Global Privacy Control now beats `?telemetry=on`.
- `applyTelemetryQuery` stores the choice and removes the parameter from the address
  bar, so a settings change survives its reload.
- Stack scrubbing drops the whole query, colons included, and keeps `:line:col`.
- Records whose data has bigints (serialised as strings), cycles (data dropped) or
  uncloneable values (data dropped before `postMessage`) no longer lose a flush.
- The hub keeps the last 256 contexts with their start times, so worker records that
  arrive after `setContext` get the context they were made under.
- Span slots come from a free list: an outer span survives any number of children;
  more than 256 open at once are counted as dropped; a double `end` is ignored.
- Network sends are one at a time (keepalive's 64 KB quota is shared); on page hide,
  beacons send errors first and stop at one quota.

## Second review round (Copilot review on PR 70)

- `?telemetry=off` stays in the URL unless the cookie was really stored, so blocked
  cookies cannot silently undo an opt-out.
- Uncloneable data is stripped per record; other records keep theirs.
- Span tokens carry a per-slot generation, so a stale token cannot end a later span.
- The network sink keeps one bounded outbox of unsent records; a record leaves it only
  when its request starts. Page hide beacons everything still queued (errors first),
  and nothing is sent twice.

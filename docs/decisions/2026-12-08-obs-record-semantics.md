# Telemetry record semantics in @arcward/obs

- Status: accepted, with point 5 changed by Paul
- Date: 2026-12-08
- Decided by: Paul, 2026-12-08 (decision card: "The exact shareable link"); proposed by Claude (obs-client task, issue #17)

## Context

`ObsRecord` in `@arcward/core` fixes the fields but not what some of them mean. The
collector, the overlay and the logs CLI read them, so the meaning has to be written down.

## Decision

1. `t` and `t0` are wall-clock milliseconds since the epoch (`performance.timeOrigin +
   performance.now()`), the same scale on every thread.
2. `count` records carry the sum over one flush interval (1 s) of one thread.
   Per-frame gauges use histograms instead.
3. `hist` records summarise 5 s of samples in 128 log buckets from 0.05 ms to 1000 ms.
4. Span sampling is per frame: each thread calls `obs.frame()` once per frame (an
   addition to the task's API); spans are kept for 1 in `sampleEvery` frames. A thread
   that never calls it keeps all spans.
5. The context address is the exact shareable world link (07): the ring name as typed,
   sector, exact position, heading and time, so any report opens in one click. Paul
   chose this over the proposed seed-and-10 m form (`seedAddress`), accepting that typed
   ring names are stored. This answers P1 of design 32 the other way. The hub no longer
   scrubs `/r/<name>` paths.
6. Browser reports seen by `ReportingObserver` become `event` records named
   `report.<type>` (for example `report.deprecation`), with URLs reduced to paths.

## Consequences

The collector stores times as given. Until `obs` is changed (a follow-up task,
`obs-exact-address`), records still carry the seed form; the change is in `seedAddress`,
the hub's scrub, their tests and design 32. No debug route that opens a ring by seed is
needed for reproducing reports.

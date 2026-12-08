# Telemetry record semantics in @arcward/obs

- Status: proposed
- Date: 2026-12-08
- Decided by: Claude (obs-client task, issue #17), for Paul to accept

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
5. The context address is `seed:<16 hex digits>[/<sector>][/<x>,<y>]`, position rounded
   to 10 m (`seedAddress`), following P1(a) of design 32. The hub scrubs anything that
   looks like a `/r/<name>` path.
6. Browser reports seen by `ReportingObserver` become `event` records named
   `report.<type>` (for example `report.deprecation`), with URLs reduced to paths.

## Consequences

The collector stores times as given. Reproducing a report needs a debug route that opens
a ring by seed (design 32). If P1 goes the other way, only `seedAddress` and the hub's
scrub change.

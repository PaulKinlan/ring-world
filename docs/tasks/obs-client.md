---
id: obs-client
title: "Telemetry client (obs)"
milestone: M1
wave: 1
package: packages/obs
owns:
  - packages/obs/**
depends_on: [core-contracts]
critical_path: false
size: M
design: [08-performance-and-observability.md, 14-threads-and-workers.md]
---

## Goal

The one instrumentation layer (08) for every thread, costing almost nothing when no
sink listens, and the main-thread hub that gathers browser reports and sends batches to
the collector.

## Consumes

`ObsRecord`, `ObsBatch`, `ObsContext`, `ThreadId`, `budgets` from `core`.

## Produces

```ts
// every thread
initObs(opts: { thread: ThreadId; port?: MessagePort; sampleEvery?: number; dev: boolean }): void
obs.span<T>(name: string, fn: () => T): T
obs.begin(name: string): number; obs.end(token: number): void    // allocation-free span pair for hot paths
obs.hist(name: string): Hist                                    // Hist.add(ms) into fixed buckets (0.05 ms .. 1000 ms, log spaced)
obs.count(name: string, v: number): void
obs.event(name: string, data?: Record<string, unknown>): void
obs.error(err: unknown, data?: Record<string, unknown>): void
installWorkerErrorHooks(): void                                 // self 'error' / 'unhandledrejection'
gpuErrorScope<T>(device: GPUDevice, label: string, fn: () => T): T   // push/pop error scopes, reports validation and OOM
watchDevice(device: GPUDevice): void                            // uncapturederror, device.lost with reason
// main thread only
startHub(opts: { endpoint: string; ctx: ObsContext; ports: MessagePort[]; flushMs: 10000 }): Hub
Hub.setContext(partial: Partial<ObsContext>): void              // address changes as you walk
Hub.addSink(sink: Sink): void                                   // console, user-timing, overlay (ui), network
```

The hub runs `ReportingObserver` (all types, `buffered: true`), `PerformanceObserver`
for `long-animation-frame`, `longtask`, `event`, `resource`, `navigation`; window
`error` and `unhandledrejection`; `performance.measureUserAgentSpecificMemory()` every
60 s when `crossOriginIsolated`. It sends with `fetch(keepalive)` and with
`navigator.sendBeacon` on `pagehide`. Errors are never sampled; spans 1 in
`sampleEvery` frames. Batches over 64 KB are split. Telemetry can be turned off
(`?telemetry=off` and a setting), which leaves only local console output.

What the context carries follows `docs/design/32` (telemetry privacy, PR 8) once it is
accepted: for example the ring seed rather than the name a player typed.

## Steps

1. Tests: disabled-sink cost (a span with no sink is under 50 ns, bench); histogram
   percentile accuracy; batching and splitting; a worker's error arrives at the hub with
   thread id; ReportingObserver path tested with a deliberate deprecation in a browser test.
2. Implement; no allocation in `begin/end/hist.add`.
3. Dev sinks: console grouping, User Timing marks on a custom track.

## Definition of done

Browser and Node tests pass; bench in log; every record carries the context fields of 08.

## Out of scope

The collector (`collector`), the on-screen overlay (`ui-overlay` reads from a sink).

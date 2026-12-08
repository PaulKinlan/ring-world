# @arcward/obs

The one telemetry layer (design 08, plan section 10). Every thread records through
`obs`; the main thread runs the hub that gathers it all and hands it to sinks.

```ts
// every thread, first thing in its entry point
initObs({ thread: 'sim', port: init.obs, dev: import.meta.env.DEV });
installWorkerErrorHooks();               // workers only; the hub covers the page

obs.frame();                             // once per frame: spans kept 1 in sampleEvery (60)
obs.span('sim.step', () => step());
const t = obs.begin('render.cull'); cull(); obs.end(t);   // allocation-free pair
const frameMs = obs.hist('frame.ms');    // keep it; frameMs.add(ms) each frame
obs.count('draws', n);                   // summed per flush (1 s)
obs.gauge('tiles.resident', n);          // overwritten per flush (1 s); latest value sent
obs.event('ring.loaded', { ms });
obs.error(err, { tile });                // never sampled, sent at once

gpuErrorScope(device, 'terrain.pipeline', () => device.createRenderPipeline(desc));
watchDevice(device);

// main thread
initObs({ thread: 'main', dev });
applyTelemetryQuery();                   // ?telemetry=off|on becomes the stored setting
const hub = startHub({ endpoint: OBS_ENDPOINT, ctx, ports: [renderObs, simObs], flushMs: 10000, dev });
hub.setContext({ address: formatAddress(worldAddress) });
hub.addSink(overlaySink);                // ui-overlay implements Sink
```

Records and their times:

- `t` and `t0` are wall-clock milliseconds since the epoch (`performance.timeOrigin +
  performance.now()`), so spans from different threads line up.
- Histograms are 128 log-spaced buckets from 0.05 ms to 1000 ms (about 8% wide). They
  are summarised as `hist` records (count, p50, p95, p99, max) and reset every 5 s.
- Counters are summed over each 1 s flush. For a per-frame gauge such as draw calls,
  use a histogram.

The hub watches `ReportingObserver` (all types, buffered), `PerformanceObserver`
(long animation frames, long tasks, event timing, resource, navigation), page `error`
and `unhandledrejection`, and `measureUserAgentSpecificMemory()` every 60 s when the page
is cross-origin isolated. It sends `ObsBatch` JSON of at most 64 KB with
`fetch(keepalive)` every `flushMs`, an error within 1 s, and `sendBeacon` on page hide.

Privacy (design 32): telemetry is on by default and off with `?telemetry=off`, the
setting (`setTelemetry(false)`, a cookie the collector also reads), or Global Privacy
Control. Off means no network sink; errors still print to the local console. The
context address carries the exact shareable world link (`formatAddress`, decision
`2026-12-08-obs-record-semantics` point 5); the hub keeps `/r/<name>` paths and canonical
world-address query parameters (`t`, `look`, `alt`, `gen`, overrides, `flags`) while
dropping unknown query secrets, fragments and email addresses. Error messages, stacks and
report bodies lose query strings and emails, and report URLs are reduced to paths.

Sinks: `consoleSink` (dev: everything, grouped; otherwise errors only), `userTimingSink`
(dev: spans as measures on an "Arcward" track group per thread in the Performance panel),
`networkSink`.

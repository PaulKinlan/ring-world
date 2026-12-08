---
id: trace-cli
title: "pnpm trace: launch Chrome and record a full browser trace"
milestone: M1
wave: 1
package: tools/trace
owns:
  - tools/trace/**
depends_on: [repo-scaffold]
critical_path: false
size: M
design: [08-performance-and-observability.md, 14-threads-and-workers.md]
---

## Goal

Paul's request (2026-12-08, obs-client thread): sometimes we need to profile with the
DevTools Performance panel or Perfetto, because some data never reaches the page: the
GPU process, Dawn (Chrome's WebGPU implementation), the compositor, V8 sampling, memory
dumps, scheduling across threads. `pnpm trace` launches Chrome, records everything from
tab start-up, runs a world address or bench scene, and writes one trace file that opens
in both ui.perfetto.dev and the DevTools Performance panel. It runs on Paul's machine
with a real GPU (headed by default) and must also run headless (CI, agents).

## Consumes

Nothing from other packages at run time. A page to load: a world address on a running
dev server (`app-shell`), any URL, or a bench scene name (`bench-harness`, when it
exists). `obs` User Timing marks show up in the trace on their own.

## Produces

```
pnpm trace <address | url | --scene name> [--base http://localhost:5173]
           [--preset all|gpu|cpu|memory|startup|light] [--seconds 10] [--headless]
           [--chrome /path/to/chrome] [--out traces/] [--format proto|json]
           [--categories a,b,-c] [--open]
```

- Default preset `all`: every useful category (below), including `disabled-by-default-*`
  ones for GPU, Dawn, V8 CPU profiling, memory-infra and DevTools timeline.
- Start-up is always captured: tracing begins before the first navigation, on a fresh
  profile, so load, worker start, shader compiles and pipeline creation are in it.
- Output `traces/<date>-<address-slug>-<preset>.(pftrace|json)` (not committed), plus a
  one-line summary: file, size, duration, and how to open it.
- `--open` prints or opens the Perfetto UI and the DevTools instructions.
- Headless uses the WebGPU flags that work here (SwiftShader); headed uses the real GPU.
- A `TRACE.md` in `tools/trace/` explaining what each preset records, how to read a
  WebGPU frame in Perfetto, and the limits.

## Steps

1. Presets as data, with a test that each one is valid and `all` is the union.
2. Launcher: Playwright Chromium (or `--chrome`), CDP `Tracing.start` with
   `transferMode: ReturnAsStream` and a trace config, then navigate, wait, stop, stream
   to file. Proto output where supported, JSON otherwise.
3. Test headless against a fixture page that creates a WebGPU device, draws, and runs a
   worker: the trace has GPU, worker and User Timing events.
4. Docs and log.

## Definition of done

`pnpm trace --headless <fixture>` writes a trace that `trace_processor` or a JSON parse
reads, with events from the renderer main thread, a worker and the GPU process. Manual
check on a machine with a GPU is listed for Paul in the log.

## Out of scope

Benchmark scenes and comparison (`bench-harness`), field telemetry (`obs-client`,
`collector`). The tool records; it does not analyse beyond a summary.

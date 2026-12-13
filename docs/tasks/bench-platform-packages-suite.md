---
id: bench-platform-packages-suite
title: "Pure JS/TS-first benchmark suite across zero-WASM platform packages: transport, input, obs, ui & capabilities"
milestone: M4
wave: 38
package: packages/ui
owns:
  - packages/transport/src/**/*.bench.ts
  - packages/input/src/**/*.bench.ts
  - packages/input/package.json
  - packages/obs/src/**/*.bench.ts
  - packages/obs/package.json
  - packages/ui/src/**/*.bench.ts
  - packages/ui/package.json
  - packages/capabilities/src/**/*.bench.ts
  - packages/capabilities/package.json
depends_on: []
critical_path: false
size: M
design:
  - 08-performance-and-observability.md
  - 14-threads-and-workers.md
  - 26-input-and-devices.md
  - 39-ai-sidekicks.md
  - 67-ui-house-style.md
  - 70-llm-wasm-decision-framework.md
---

## Goal

Ensure Arcward's five pure-JS/TS platform and UI packages (`@arcward/transport`, `@arcward/input`, `@arcward/obs`, `@arcward/ui`, `@arcward/capabilities` — totaling `73,405` runtime TS LOC and `0` `.wasm` modules) have first-class, tracked benchmarks against `FRAME_BUDGET_MS.ui <= 1.0 ms/frame` and `FRAME_BUDGET_MS.mainThread <= 2.0 ms/frame`. Per Paul's explicit directive, pure JS/TS subsystems with zero WASM MUST be benchmarked continuously so we catch pure-JS regressions (object churn, GC pressure, DOM diffing, telemetry serialization, capability search, binary pose/packet framing) AND objectively verify whether any platform hot path ever warrants WASM (`ALGO_TS_FIRST` / `SKIP` vs. `WAT_RECOMMENDED`).

## Consumes

- Existing public APIs of `@arcward/transport`, `@arcward/input`, `@arcward/obs`, `@arcward/ui`, and `@arcward/capabilities`.
- `FRAME_BUDGET_MS` (`ui: 1.0 ms`, `mainThread: 2.0 ms`) from `@arcward/core`.

## Produces

- `packages/transport/src/transport.bench.ts`: pure-TS message framing, `44`-byte binary PosePacket encode/decode throughput, SharedArrayBuffer / Transferable ring-buffer throughput, and backpressure queue latency (complementing existing `vitest.bench.config.ts`).
- `packages/input/src/input.bench.ts` & `"bench"` script in `packages/input/package.json`: pure-TS action binding resolution, keyboard/mouse/gamepad/touch frame snapshot sampling, deadzone/curve evaluation, and chord matching (`60–120 Hz` budget).
- `packages/obs/src/obs.bench.ts` & `"bench"` script in `packages/obs/package.json`: pure-TS `Histogram.add()`, percentile extraction (`p50`/`p95`/`p99`), counter/span recording, PII/error scrubbing, and 5-second flush serialization — verifying `< 0.05 ms/frame` observability tax.
- `packages/ui/src/ui.bench.ts` & `"bench"` script in `packages/ui/package.json`: pure-TS HUD state diffing, adaptive scrim contrast calculation, compass/minimap/ticker coordinate formatting, notification queue filtering, and localization/key-label formatting against `FRAME_BUDGET_MS.ui <= 1.0 ms` (zero DOM required in Node, or lightweight pure-TS layout/state helpers).
- `packages/capabilities/src/capabilities.bench.ts` & `"bench"` script in `packages/capabilities/package.json`: pure-TS capability registry lookup, keyword/semantic tool search, and schema validation throughput.

## Steps

1. Inspect each of the 5 packages' exported hot paths and verify zero-DOM Node-runnable entrypoints.
2. Author all five `.bench.ts` suites measuring pure-JS/TS `p50`/`p95` latency, ops/s, and heap allocation behavior (`process.memoryUsage().heapUsed` delta on warm loops) with checksum sinks.
3. Evaluate every measured hot path through the Design 70 Stage 0/1 classifier (documenting why DOM/string/JSON/event-dispatch paths remain `ALGO_TS_FIRST` / `SKIP` in pure JS/TS, while flagging any pure-TS numeric hotspot > `0.25 ms` for algorithmic optimization).
4. Add `"bench": "vitest bench --run"` scripts to `packages/{input,obs,ui,capabilities}/package.json` (preserving `packages/transport/package.json`'s existing `bench` script).
5. Run all 5 package benchmarks, `tsc --noEmit`, `biome check`, and Node unit tests; record the complete 5-package pure-JS/TS scorecard in `docs/log/YYYY-MM-DD-bench-platform-packages-suite.md`.

## Definition of done

- All 5 platform packages (`transport`, `input`, `obs`, `ui`, `capabilities`) have working `.bench.ts` suites and `pnpm --filter <pkg> bench` commands running cleanly in Node (`< 30 s` combined).
- Confirms `obs` telemetry overhead `< 0.05 ms/frame`, `ui` pure-TS HUD update logic well under `1.0 ms/frame`, and `transport` `44`-byte pose framing well under `0.1 ms` for `64` peers.
- Zero edits outside owned `*.bench.ts` and `package.json` files (plus work log); zero dependency changes.
- `pnpm check --strict` passes on the PR head.

## Out of scope

- Modifying runtime code in `transport`, `input`, `obs`, `ui`, or `capabilities` (benchmarks first; algorithmic fixes go in follow-up PRs).
- Touching `packages/core`, `packages/perfkit`, or `packages/testkit`.

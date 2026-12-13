# Pure JS/TS Platform Benchmark Suite (#5642)

**Task:** `docs/tasks/bench-platform-packages-suite.md` (`Closes #5642`, `Refs #5376`)  
**Branch:** `antigravity/bench-5642-platform-packages-suite`  
**Environment:** Node `v26.8.2` (`--experimental-vm-modules`), Vitest `5.1.1` / Tinybench `6.2.3`, Darwin ARM64  
**Combined Runtime:** **`22 s` wall-clock** across all 5 packages (`18.84 s` summed Vitest durations; target `< 30 s`, zero Chromium launches)

## 1. Budget & Objective Compliance

| Package | Budget / Constraint | Measured `p50` | Measured `p95` | Headroom vs Budget | Status |
| --- | --- | ---: | ---: | ---: | --- |
| `@arcward/transport` | `64`-peer `44`-byte pose framing `<< 0.1 ms` | `0.0128 ms` (`12.8 µs`) | `0.0144 ms` (`14.4 µs`) | **`6.95×` below** (`0.0144 / 0.100 ms`) | PASS |
| `@arcward/obs` | Per-frame observability tax `< 0.05 ms/frame` | `0.00017 ms` (`0.17 µs`) | `0.00018 ms` (`0.18 µs`) | **`277×` below** (`0.00018 / 0.050 ms`) | PASS |
| `@arcward/ui` | `FRAME_BUDGET_MS.ui <= 1.0 ms/frame` | `0.0067 ms` (`6.7 µs`) | `0.0071 ms` (`7.1 µs`) | **`141×` below** (`0.0071 / 1.000 ms`) | PASS |
| `@arcward/input` | `60–120 Hz` capture inside `mainThread <= 2.0 ms` | `0.00057–0.00095 ms` | `0.00059–0.00097 ms` | **`> 2,000×` below** (`2.000 ms`) | PASS |
| `@arcward/capabilities` | Tool search & schema guard inside sidekick turn | `0.00090–0.0162 ms` | `0.00113–0.0255 ms` | All ops `< 0.13 ms` | PASS |

No pure-TS numeric hotspot in any of the 5 packages exceeds `0.25 ms` (`p95 max = 0.1245 ms` on 48-tool search index build).

---

## 2. Cold ESM Parse Footprint (`vm.SourceTextModule`)

Measured via `node:module` `stripTypeScriptTypes(..., { mode: 'strip' })` + `new vm.SourceTextModule(js)` across all non-test runtime `.ts` files in each package `src/` directory:

| Package | Runtime `.ts` Files | Stripped JS Bytes | Cold `SourceTextModule` Parse | Design 70 Stage 0 Finding |
| --- | ---: | ---: | ---: | --- |
| `@arcward/transport` | `12` | `109,175 B` (`106.6 KiB`) | **`1.35 ms`** | Tiny edge/worker footprint; `0` `.wasm` modules needed |
| `@arcward/input` | `15` | `136,198 B` (`133.0 KiB`) | **`1.34 ms`** | Lightweight main-thread capture; `0` `.wasm` modules needed |
| `@arcward/obs` | `16` | `107,127 B` (`104.6 KiB`) | **`1.19 ms`** | Lightweight telemetry recorder; `0` `.wasm` modules needed |
| `@arcward/capabilities` | `5` | `21,515 B` (`21.0 KiB`) | **`0.58 ms`** | Minimal sidekick/MCP schema + search kernel; `0` `.wasm` |
| `@arcward/ui` | `184` | `1,977,988 B` (`1.89 MiB`) | **`14.53 ms`** | Largest pure-TS parse surface across 49 panels — validates keeping lazy panel code-splitting (`lazy.ts`) and English-only eager i18n (`design/63`) rather than adding any WASM overhead |

---

## 3. Empirical Per-Subsystem Benchmark Scorecard

Note on warm-loop `heapUsed`: reported as signed `process.memoryUsage().heapUsed` delta divided by total warm-loop calls. Negative values indicate V8 young-gen scavenge GC reclaimed prior ephemeral allocations during the measurement loop; near-zero values (`<= 16 B/op`) confirm zero-allocation steady-state loops.

### 3.1 `@arcward/transport` (`NODE_OPTIONS='--experimental-vm-modules' pnpm --filter @arcward/transport exec vitest bench --run --project "node (bench)"`, `5.42 s`)

| Benchmark | Warm `p50` | Warm `p95` | Throughput (`ops/s`) | Vitest `mean` (`hz`) | Warm `heapUsed` Delta |
| --- | ---: | ---: | ---: | ---: | ---: |
| `pose-encode-zero-alloc-1p` | `0.000083 ms` (`83 ns`) | `0.000096 ms` | `11,640,205` | `0.0001 ms` (`11.52M`) | `+0.9 B/op` |
| `pose-decode-1p` | `0.000069 ms` (`69 ns`) | `0.000075 ms` | `14,164,812` | `0.0001 ms` (`12.92M`) | `+368.7 B/op` |
| `pose-64peer-encode-decode` | `0.012845 ms` (`12.8 µs`) | `0.014383 ms` | `76,010` | `0.0173 ms` (`58.56k` incl. sort) | `-11,004 B/op` (scavenged) |
| `presence-interest-sort-64p` | `0.003431 ms` (`3.4 µs`) | `0.003693 ms` | `279,662` | — | `+378.8 B/op` |
| `snapshot-seqlock-write-read` | `0.000540 ms` (`0.54 µs`) | `0.000573 ms` | `1,811,849` | `0.0003 ms` (`3.42M–3.69M` ea) | `+392.8 B/op` |
| `snapshot-copy-fallback-write` | `0.000487 ms` (`0.49 µs`) | `0.000498 ms` | `2,045,575` | `0.0005 ms` (`2.06M`) | `+336.1 B/op` |
| `ws-port-binary-roundtrip-44b` | `0.000012 ms` (`12 ns`) | `0.000012 ms` | `82,473,955` | `0.0000 ms` (`30.40M`) | `+0.03 B/op` |
| `ws-port-json-control-roundtrip` | `0.000489 ms` (`0.49 µs`) | `0.000493 ms` | `2,029,839` | `0.0006 ms` (`1.88M`) | `+616.1 B/op` |

Vitest `IndexedHeap` 64-job push/update/pop cycle: `0.0015 ms` mean (`662,475 ops/s`). Vitest `LinkQualityTracker` `recordSample + getSnapshot`: `< 0.0001 ms` mean (`23.64M ops/s`).

### 3.2 `@arcward/input` (`pnpm --filter @arcward/input bench`, `4.16 s`)

| Benchmark | Warm `p50` | Warm `p95` | Throughput (`ops/s`) | Vitest `mean` (`hz`) | Warm `heapUsed` Delta |
| --- | ---: | ---: | ---: | ---: | ---: |
| `compile-bindings` (`18` actions) | `0.001265 ms` (`1.26 µs`) | `0.001313 ms` | `794,743` | `0.0013 ms` (`807.0k`) | `-852.9 B/op` (scavenged) |
| `key-look-snapshot-frame` | `0.000573 ms` (`0.57 µs`) | `0.000592 ms` | `1,749,190` | `0.0006 ms` (`1.67M`) | `+177.8 B/op` |
| `gamepad-poll-60hz` | `0.000950 ms` (`0.95 µs`) | `0.000972 ms` | `1,048,313` | `0.0012 ms` (`855.4k`) | `+96.1 B/op` |
| `shapeStick-radial-curve` | `0.000038 ms` (`38 ns`) | `0.000042 ms` | `27,052,647` | `0.0000 ms` (`22.37M`) | `+31.1 B/op` |
| `flight-stick-to-actions` | `0.000087 ms` (`87 ns`) | `0.000095 ms` | `11,224,191` | `0.0001 ms` (`7.39M` + merge) | `+128.3 B/op` |
| `orientation-quat-attitude` | `0.000199 ms` (`199 ns`) | `0.000218 ms` | `4,856,511` | `0.0002 ms` (`5.91M`) | `-69.4 B/op` (scavenged) |

Vitest `rebindAction` conflict-swap: `0.0044 ms` mean (`233.6k ops/s`). Vitest `createWheelLimiter.apply`: `< 0.0001 ms` (`36.12M ops/s`). Vitest compiled Map 6-key lookup: `< 0.0001 ms` (`20.27M ops/s`).

### 3.3 `@arcward/obs` (`pnpm --filter @arcward/obs bench`, `4.47 s`)

| Benchmark | Warm `p50` | Warm `p95` | Throughput (`ops/s`) | Vitest `mean` (`hz`) | Warm `heapUsed` Delta |
| --- | ---: | ---: | ---: | ---: | ---: |
| `hist-add-sample` | `0.000012 ms` (`12 ns`) | `0.000027 ms` | `60,231,857` | `0.0000 ms` (`38.10M`) | `+3.6 B/op` |
| `hist-summary-percentiles` | `0.000155 ms` (`155 ns`) | `0.000168 ms` | `6,423,292` | `0.0001 ms` (`7.98M`) | `+164.4 B/op` |
| `obs-begin-end-span` | `0.000079 ms` (`79 ns`) | `0.000087 ms` | `12,435,745` | `0.0001 ms` (`12.66M`) | `+133.7 B/op` |
| `per-frame-obs-budget` | `0.000173 ms` (`173 ns`) | `0.000180 ms` | `5,616,453` | `0.0002 ms` (`6.06M`) | `-1,210.5 B/op` (scavenged) |
| `scrub-text-url-addr` | `0.001428 ms` (`1.43 µs`) | `0.001464 ms` | `697,370` | `0.0014 ms` (`698.8k`) | `+754.1 B/op` |
| `scrub-stack-4frames` | `0.002959 ms` (`2.96 µs`) | `0.002983 ms` | `337,100` | `0.0030 ms` (`338.2k`) | `-894.4 B/op` (scavenged) |
| `split-batches-64records` | `0.034394 ms` (`34.4 µs`) | `0.035311 ms` | `29,053` | `0.0436 ms` (`23.00k`) | `-2,233.0 B/op` (scavenged) |

### 3.4 `@arcward/ui` (`pnpm --filter @arcward/ui bench`, `2.36 s`)

| Benchmark | Warm `p50` | Warm `p95` | Throughput (`ops/s`) | Vitest `mean` (`hz`) | Warm `heapUsed` Delta |
| --- | ---: | ---: | ---: | ---: | ---: |
| `hud-metrics-add-group` (`12` records) | `0.003955 ms` (`3.96 µs`) | `0.004394 ms` | `246,099` | `0.0040 ms` (`255.2k`) | `+1,136.0 B/op` |
| `hud-perf-snapshot-export` | `0.003913 ms` (`3.91 µs`) | `0.005575 ms` | `229,789` | `0.0040 ms` (`256.6k`) | `+2,408.3 B/op` |
| `waypoints-16-project-zero-alloc` | `0.002749 ms` (`2.75 µs`) | `0.002819 ms` | `363,489` | `0.0025 ms` (`395.8k`) | `+1,536.6 B/op` |
| `scrim-compass-mode-frame` | `0.000199 ms` (`0.20 µs`) | `0.000206 ms` | `5,082,462` | `0.0005 ms` (`2.15M` + `parse`) | `+413.2 B/op` |
| `weather-and-errors-queue` (`20` errors) | `0.007259 ms` (`7.26 µs`) | `0.009084 ms` | `131,239` | `0.0073 ms` (`139.4k`) | `-413.4 B/op` (scavenged) |
| `formatters-shortcut-i18n` | `0.000558 ms` (`0.56 µs`) | `0.000691 ms` | `1,706,975` | `0.0011 ms` (`902.9k` full mix) | `+857.9 B/op` |
| `full-pure-ts-ui-frame-bundle` | `0.006722 ms` (`6.72 µs`) | `0.007110 ms` | `148,174` | `0.0070 ms` (`144.0k`) | `-6.0 B/op` (scavenged) |

### 3.5 `@arcward/capabilities` (`pnpm --filter @arcward/capabilities bench`, `2.43 s`)

| Benchmark | Warm `p50` | Warm `p95` | Throughput (`ops/s`) | Vitest `mean` (`hz`) | Warm `heapUsed` Delta |
| --- | ---: | ---: | ---: | ---: | ---: |
| `registry-project-48` (`3` surfaces) | `0.013781 ms` (`13.8 µs`) | `0.015359 ms` | `71,529` | `0.0136 ms` (`75.2k`) | `+1,776.8 B/op` |
| `search-index-build-48` | `0.121829 ms` (`121.8 µs`) | `0.124498 ms` | `8,208` | `0.1227 ms` (`8.2k`) | `+6,577.0 B/op` |
| `warm-tool-search` (`createToolSearch`) | `0.002338 ms` (`2.34 µs`) | `0.002985 ms` | `408,082` | `0.0051 ms` (`202.3k`) | `+615.6 B/op` |
| `cold-findTools-copy` (decode + query) | `0.016191 ms` (`16.2 µs`) | `0.025507 ms` | `54,084` | `0.0191 ms` (`58.5k`) | `+2,981.7 B/op` |
| `validate-args-valid` | `0.000904 ms` (`0.90 µs`) | `0.001131 ms` | `1,006,701` | `0.0009 ms` (`1.11M`) | `-372.8 B/op` (scavenged) |
| `validate-serialized-json` | `0.001471 ms` (`1.47 µs`) | `0.001493 ms` | `669,166` | `0.0015 ms` (`679.4k`) | `-937.7 B/op` (scavenged) |

---

## 4. Design 70 Stage 0 / Stage 1 Classifier Evaluation

Every subsystem across all 5 packages stays in **pure JS/TS (`0` `.wasm` modules)**:

| Subsystem | Design 70 Gate Result | Verdict | Technical Rationale |
| --- | --- | --- | --- |
| `@arcward/transport` (`presence-wire`, `snapshot`, `ws-port`, `link-quality`, `heap`) | Stage 0: host `DataView`/`ArrayBuffer`/strings/events (`0` dense loops > `0.25 ms`); `64`-peer codec `14.4 µs` `p95` | `ALGO_TS_FIRST` / `SKIP` | `encodePosePacket` writes `44 B` directly via cached `DataView` at `11.6M ops/s`; `SnapshotWriter`/`SnapshotReader` operate directly on shared `Int32Array`/`Float64Array` seqlock slots; WebSocket framing handles JS objects/JSON strings natively without WASM marshaling. |
| `@arcward/input` (`capture`, `bindings`, `gamepad`, `flight-stick`, `orientation/quat`, `wheel`, `rebind`) | Stage 0: DOM events + `Map` dispatch (`0.57–1.26 µs`) + tiny `3D` quat/axis helpers (`38–199 ns`) | `ALGO_TS_FIRST` / `SKIP` | Scalar/4-component math (`shapeStick`, `orientationToQuat`, `stickToActions`) is `2–40` FP ops/call; WASM boundary overhead would cost more than the entire computation. Zero allocations via `out` structs already keep GC flat. |
| `@arcward/obs` (`hist`, `recorder`, `scrub`, `batch`) | Stage 0: typed-array ring (`12–173 ns`) + JS regex PII scrub + JSON serialization (`34 µs` / 64 recs) | `ALGO_TS_FIRST` / `SKIP` | `Hist.add()` runs at `60M ops/s` via log2 bucket index; `obs.begin/end` is typed-array slot stack at `12.4M ops/s`; string scrubbing & `JSON.stringify` belong in native V8 C++ builtins, not WASM. |
| `@arcward/ui` (`perf-hud`, `waypoints/project`, `scrim`, `compass`, `mode`, `weather-hud`, `errors`, `format`, `i18n`, `key-labels`) | Stage 0: string/Intl formatting, `Map` aggregation, `16`-waypoint projection (`2.75 µs`) — full pure-TS frame `< 0.008 ms` | `ALGO_TS_FIRST` / `SKIP` | Full UI pure-TS frame update uses `0.7%` of `1.0 ms` UI budget. The dominant cost in `ui` is cold JS ESM parse (`14.53 ms` across `184` modules, `1.89 MiB`), reinforcing lazy panel loading rather than adding WASM bytes. |
| `@arcward/capabilities` (`registry`, `search`, `validate`) | Stage 0: JSON schema AST recursion + `TextDecoder`/`JSON.parse` + object sanitization (`0.9–16 µs`; `124 µs` index build) | `ALGO_TS_FIRST` / `SKIP` | `validateArgs` validates structured JS objects via `Object.getOwnPropertyDescriptor` at `1.0M+ ops/s`; WASM cannot traverse host JS property descriptors without JS glue. |

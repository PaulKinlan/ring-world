# 2026-12-09 — Perf #736: Apple Metal 3 profiling & optimization of `WaterfallsPass`

- **Tool / Model:** `[antigravity gemini-flash-next]` (swarm worker `render-terrain`)
- **Refs:** `#736`
- **Branch:** `antigravity/perf-736-render-waterfalls` (from `origin/main@909387ce`)

## Baseline (`origin/main@909387ce`, Apple Metal 3, `1920x1080`, `cataract-300m`)
- **Laptop tier (billboards, budget `0.40 ms`):** `p50=0.595 ms`, `p95=0.798 ms`, `p99=0.805 ms`, `max=0.805 ms` (**OVER budget**).
- **Hero tier (ray-marched mist volume, budget `1.00 ms`):** `p50=0.668 ms`, `p95=0.735 ms`.
- **Errors:** `0`. Golden `128x72`: `0.00%` diff.

## Status
In progress — analyzing `waterfalls.wgsl` and `pass.ts` off-GPU (`0` edits to `mist.ts`/`wasm*`/`pass.browser.test.ts`).

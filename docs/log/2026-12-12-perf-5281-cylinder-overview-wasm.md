# 2026-12-12 — Perf #5281: Closed-cylinder generateOverview WAT/WASM kernel (0-ULP, 0 imports)

**Issue:** #5281 (board `#13014`)  
**Author:** Antigravity Gemini (`render-sky`)  
**Scope:** `packages/worldgen/src/generators/overview-wasm/**`, `packages/worldgen/src/generators/{cylinder-generator.ts,oneill-banded-v1.ts,oneill-habitat-v1.ts,topopolis-v1.ts}`, `docs/log/2026-12-12-perf-5281-cylinder-overview-wasm.md` (`0` overlap with `telescope/**`, `season-look/**`, or `packages/core`)

## Baseline Pure-TS Profile (`origin/main` `a9c758dad`, Vite SSR Node 26)

| Subsystem / Generator | Config | Before (ms) | Notes |
| --- | --- | --- | --- |
| `overview` `ring-v1` (WASM reference) | `4096x64` / `16384x32` | `8.45` / `18.38` | Uses `overview-kernel.wat` |
| `overview` `oneill-habitat-v1` (TS) | `4096x64` | `346.82` | Pure-TS per-texel `sampleCoarse` |
| `overview` `oneill-banded-v1` (TS) | `4096x64` | `200.99` | Pure-TS per-texel `sampleCoarse` |
| `overview` `topopolis-v1` (TS) | `4096x64` | `364.10` | Pure-TS per-texel `sampleCoarse` |

## Kernel Design Plan

- `packages/worldgen/src/generators/overview-wasm/cylinder-overview-kernel.wat` (`<= 4,096 B`, `0` WASM imports, static linear memory):
  - Processes horizontal strip blocks `(cw <= 512, rh <= 64, cw * rh <= 8,192)` so L1/L2 memory footprint stays compact (~`448 KiB`, 7 pages) and column setup + per-octave X prep amortize across all rows in the block.
  - Shares separable 2D periodic lattice `fbm2` (`macro` + `hills`) and `ridged2` (`ridges`) loops across `mode = 0` (`oneill-habitat-v1`), `mode = 1` (`oneill-banded-v1`), and `mode = 2` (`topopolis-v1`).
  - Window columns on `oneill-banded-v1` (`COL_WIN[x] === 1`) skip all macro and local octave noise evaluations and emit pre-packed mullion/glaze RGBA8.
  - Emits exact `f32` (`Float32Array`) heights and packed little-endian `RGBA8` (`Uint8Array`) albedo directly into linear memory (`0-ULP` bit-exact parity with pure-TS fallback).

## Verification Log

- _In progress: building `.wat` -> `.wasm`, wiring runtime, verifying 0-ULP parity and `@arcward/perfkit` speedups._

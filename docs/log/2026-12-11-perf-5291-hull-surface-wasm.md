# 2026-12-11 — `perf-5291`: 0-ULP WAT/WASM Kernel for Outer-Hull Underside Surface (`worldgen-hull`)

- **Issue:** #5291 (`perf`, `size-M`)
- **Branch:** `antigravity/perf-5291-hull-surface-wasm`
- **Agent:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)

## Summary

Accelerated `packages/worldgen/src/hull/` (`hullSurfaceInto` / `hullSurface`, Design 60 *The hull walk*) with a hand-written, zero-import WebAssembly kernel (`hull-kernel.wat` -> `hull-kernel.wasm`), retaining the pure-TypeScript implementation (`hullSurfaceIntoTs`) as the transparent fallback (safe on runtimes without dynamic Wasm compilation such as Cloudflare Workers) and 0-ULP bit-exact parity oracle.

### What changed

- Added [`packages/worldgen/src/hull/wasm/hull-kernel.wat`](../../packages/worldgen/src/hull/wasm/hull-kernel.wat):
  - Fused 3-probe finite-difference `eval(nTs0, nS, sNorm, safeU, detail)` evaluating center, `+stepS`, and `+stepU` probes, outward surface normal `(normalS, normalU, normalH)`, all 8 structural underside feature stages (O'Neill Option B mullions/glazing, 32 m modular deck plates & panel seams, 512 m primary girders & rib nodes, 64 m secondary cross-ribs, 512 m bolted patch bays, 1,024 m thermal radiator fields + 4 m louver fins, 1,024 m deep-sea spill-pipe vent manifolds, 2,048 m meteorite impact scars + micro-pits, and rim-wall buttress roots), plus fine-detail hatch door well & lock-ring apron overlays.
  - Bounded linear memory `(memory (export "mem") 1 2)` (`64–128 KiB`), zero external WASM imports, and an in-WASM 64-entry direct-mapped spill-pipe sea cache (populated lazily on cache miss from `hctx.spillSeaCache` / `heightAt`).
  - Compiled size: **`4,053 B`** (`<= 4,096 B` synchronous main-thread compilation cap).
- Added [`packages/worldgen/src/hull/wasm/build.ts`](../../packages/worldgen/src/hull/wasm/build.ts) (`wat2wasm` build + `--check` verifier enforcing `<= 4,096 B`, `WebAssembly.validate`, and zero external imports), generated `hull-kernel.wasm`, and `bytes.ts`.
- Added [`packages/worldgen/src/hull/wasm/runtime.ts`](../../packages/worldgen/src/hull/wasm/runtime.ts) with an `atob`-free base64 decoder, synchronous cached `WebAssembly.Module`/`Instance`, 1-entry `RingContext` header sync, 1-entry hatch super-cell register cache (eliminating per-probe string-key allocations on the hot path), and safe fallback to pure TS when a fine-detail finite-difference probe straddles a hatch super-cell boundary or when dynamic Wasm compilation is disallowed.
- Updated [`packages/worldgen/src/hull/surface.ts`](../../packages/worldgen/src/hull/surface.ts) to route `hullSurfaceInto` through `evalHullSurfaceWasmInto` while exporting `hullSurfaceIntoTs` as the pure-TS fallback and parity oracle.
- Added [`packages/worldgen/src/hull/wasm/wasm.test.ts`](../../packages/worldgen/src/hull/wasm/wasm.test.ts) covering binary invariants, `build.ts --check`, bit-exact 0-ULP (`BigUint64Array`) parity across all 7 ring configurations (`small`, `tuned`, `bishop`, `orbital`, `great`, O'Neill Option A & B), all 3 detail levels, all 9 hull materials, all 6 notable feature classes, seam wraps, extreme `ts0`, rim edges, non-finite inputs, and `@arcward/perfkit` CPU budgets.

## Measurements (`@arcward/perfkit` `measureBudget`, Node v25.3.0)

| Benchmark | Pure TS (before, `603e11a06`) | WAT/WASM (after) | Speedup |
| --- | --- | --- | --- |
| `hullSurfaceInto(1,024 fine)` (`hull.test.ts`, `32×32`) | `2.81 ms` raw / `2.55 ms` norm | `0.26 ms` raw / `0.24 ms` norm | **`~10.8×` raw / `~10.6×` norm** |
| `hullSurfaceInto(1,024 fine)` (`wasm.test.ts`, `32×32`) | — | `0.241 ms` raw / `0.232 ms` norm | budget `1 ms` |
| `hullSurfaceInto(4,225 fine)` (`wasm.test.ts`, `65×65`) | `~11.6 ms` raw (extrapolated) | `1.112 ms` raw / `1.112 ms` norm | budget `4 ms` |

- Binary size: **`4,053 B`** (`<= 4,096 B` cap), **`0`** external WASM imports, `WebAssembly.validate` PASS, `node packages/worldgen/src/hull/wasm/build.ts --check` PASS.
- Bit-exact parity: **`0` ULP** across `> 3,700` probes spanning all 7 ring classes, all 3 detail levels, all 9 materials, and all 6 notable feature kinds.

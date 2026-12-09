# 2026-12-09 — Render models GLB WAT/WASM vertex unpacker, bounds scanner & geometry verifier (`#1963`)

**Tool / model:** `[antigravity gemini-flash-next]` (`@render-trees`)
**Branch:** `antigravity/perf-render-models-glb-wasm` (based on `origin/main@46ababa3`)
**Closes:** `#1963`

## Summary

Implemented a **979 B** (`<= 4,096 B`) zero-import synchronous WAT/WASM kernel (`packages/render/src/models/glb-wasm/glb-kernel.wat`) and TypeScript loader/adapter (`packages/render/src/models/glb-wasm.ts`) wired into `readModelGlbWithLayout` (`packages/render/src/models/glb.ts`), with `workerd`-safe TypeScript fallbacks (`unpackInterleavedGlbVerticesTs`, `scanTightGlbPositionBoundsTs`, `verifyGlbIndicesRangeTs`).

- **De-interleave + finiteness + bounds:** Every committed `.glb` asset under `assets/models/` uses the 24-byte interleaved `MODEL_VERTEX_LAYOUT` stride. `deinterleave_and_bounds` chunks up to `16,384` vertices per call inside fixed `16`-page (`1 MiB`) WASM memory, de-interleaving `POSITION`, `_NORMAL_OCT`, `TEXCOORD_0`, and `_MASKS` into a single planar `ArrayBuffer` (copying back via one `memcpy` when `vertexCount <= 16,384`), checking IEEE-754 finite exponents, and computing exact `f64` AABB + left-to-right `maxR2` with zero ULP drift.
- **Tight position bounds & index verification:** `scan_tight_bounds` (sharing internal `$scan_bounds`) and paired-load `verify_u16_indices` / `verify_u32_indices` preserve exact global vertex/index error messages across chunk boundaries.
- **`apps/web` TypeScript compatibility & CI gating:** `decodeGlbWasmBase64` uses a structural `Buffer` type without requiring `@types/node`, and `build.ts --check` probes `resolveWat2Wasm()` cleanly so CI without `wat2wasm` still validates `.wasm <= 4,096 B` and `bytes.ts` sync.
- **Disjoint file scope:** Zero edits to `packages/render/src/models/wasm/*`, `packages/render/src/models/pass.ts`, `packages/render/src/models/model.wgsl.ts`, `packages/core`, or `pnpm-lock.yaml`.

## Benchmark & Size (`bench-glb-wasm.mjs`, Node)

| Asset / Case | Verts / Indices | End-to-End `readModelGlbWithLayout` (`us`) | Kernel-Only (`us`) |
| --- | ---: | ---: | ---: |
| `craft/personal-ship/personal-ship.2e637171.glb` | `3,184 / 19,512` | `56.7 -> 28.7` (`1.98x`) | `44.6 -> 18.1` (`2.46x`) |
| `ruin/arch-1/arch-1.ba1f3346.glb` | `5,194 / 15,264` | `64.0 -> 41.3` (`1.55x`) | `52.8 -> 24.5` (`2.16x`) |
| `ruin/arch-9/arch-9.23e350de.glb` | `4,770 / 14,472` | `69.3 -> 41.5` (`1.67x`) | `52.9 -> 22.5` (`2.35x`) |
| `ruin/plinth-1/plinth-1.dd1ddf4e.glb` | `9,882 / 23,232` | `115.3 -> 66.6` (`1.73x`) | `89.4 -> 43.9` (`2.04x`) |
| `ruin/plinth-9/plinth-9.537c4100.glb` | `4,954 / 14,712` | `62.1 -> 38.5` (`1.61x`) | `48.7 -> 22.5` (`2.17x`) |
| `ruin/tower-1/tower-1.f13a38d0.glb` | `7,974 / 21,228` | `93.5 -> 53.4` (`1.75x`) | `75.1 -> 36.7` (`2.05x`) |
| `ruin/tower-9/tower-9.187dfd07.glb` | `8,194 / 21,888` | `106.4 -> 68.7` (`1.55x`) | `77.7 -> 37.1` (`2.09x`) |
| `ruin/wall-1/wall-1.a27d27e2.glb` | `6,699 / 20,040` | `80.9 -> 48.8` (`1.66x`) | `72.5 -> 30.7` (`2.36x`) |
| `ruin/wall-9/wall-9.bb49b19c.glb` | `8,877 / 23,664` | `109.1 -> 63.1` (`1.73x`) | `84.6 -> 40.2` (`2.11x`) |
| `40k-tri tight kernel` (`u16`) | `20,164 / 120,000` | `—` | `181.9 -> 75.2` (`2.42x`) |

Compiled binary size: **`979 bytes`** (`<= 4,096 B`, `0` external imports).

Rule-9 calibrated CI budget outputs (`vitest run --project node`):
- `[render-models-glb-wasm] plinth-1 decode: raw=0.171 ms, norm=0.029 ms (runner=6.00x, 10xLimit=80.0 ms)`
- `[render-model-reader] 40k-tri decode: raw=0.200 ms, norm=0.078 ms (runner=5.15x, budget=8 ms)`

## Verification (run after final code edit)

- `node packages/render/src/models/glb-wasm/build.ts --check` → `glb-kernel.wasm: 979 bytes (<= 4096)`
- `pnpm biome check --write ...` → `Checked 5 files in 35ms` (`0` errors)
- `pnpm turbo run typecheck lint --affected` → `4 successful, 4 total` (`@arcward/render:typecheck`, `@arcward/render:lint`, `@arcward/web:typecheck`, `@arcward/web:lint` in `2.549s`)
- `pnpm --filter @arcward/render exec vitest run --project node` → `Test Files 126 passed (126)`, `Tests 821 passed (821)` (`src/models/glb-wasm.test.ts` `4/4`, `src/models/glb.test.ts` `4/4`, `Duration 8.22s`)
- `node tools/check/src/cli.ts` → `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`
- `pnpm --filter @arcward/web build` → `built in 726ms`

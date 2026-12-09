# 2026-12-09 — Terrain CDLOD WAT/WASM tile selector & frustum/error evaluator (`#1903`)

**Tool / model:** `[antigravity gemini-flash-next]` (`@render-trees`)
**Branch:** `antigravity/perf-render-terrain-select-wasm` (based on `origin/main@d293b1a1`)
**Closes:** `#1903`

## Summary

Implemented a `4,045 B` (`<= 4,096 B`) zero-import standalone WebAssembly kernel (`packages/render/src/terrain/wasm/select-kernel.wat`) and synchronous loader/adapter (`packages/render/src/terrain/wasm.ts`) wired into `selectTilesInto` in `packages/render/src/terrain/select.ts`, with automatic fallback to `selectTilesIntoTs` (for runtimes such as `workerd` where synchronous `new WebAssembly.Module` is unavailable).

- **Stateful resumable WASM traversal:** `select_begin()` and `select_resume(hasBounds, minH, maxH)` evaluate curved-ring CDLOD quadtree bounds, Cody-Waite `sin`/`cos` frustum testing, LOD screen-space error binary search, distance-cap binary search, and final tile insertion sort directly in linear memory, pausing only to look up `params.tileHeightBounds` via a frame-scoped 2,048-entry bounds hash cache when the host supplies a callback (such as `TerrainPass`), with zero WASM imports.
- **`apps/web` TypeScript compatibility:** `decodeTerrainSelectWasmBase64` in `packages/render/src/terrain/wasm.ts` avoids referencing `@types/node` `Buffer` directly so `@arcward/web:typecheck` compiles cleanly without `@types/node`.
- **File boundaries:** Zero edits to `packages/render/src/terrain/pass.ts`, `packages/render/src/terrain/cache*`, `packages/core`, or `pnpm-lock.yaml`.

## Owned files touched

- `packages/render/src/terrain/wasm/select-kernel.wat`
- `packages/render/src/terrain/wasm/select-kernel.wasm` (`4,045` bytes)
- `packages/render/src/terrain/wasm/build.ts`
- `packages/render/src/terrain/wasm/bytes.ts`
- `packages/render/src/terrain/wasm.ts`
- `packages/render/src/terrain/wasm.test.ts`
- `packages/render/src/terrain/select.ts`
- `docs/log/2026-12-09-render-terrain-select-wasm.md`

## Benchmark & Measurements

Measured in Node via isolated microbenchmark across representative ring configurations (`2026-12-09`):

| Scenario | TS (`us`) | WASM (`us`) | Speedup |
| --- | ---: | ---: | ---: |
| `great-high-max256 (no callback)` (`n=250`) | `506.91` | `172.04` | `2.95x` |
| `great-low-unbounded (no callback)` (`n=202`) | `51.37` | `18.84` | `2.73x` |
| `great-high-distcap64 (no callback)` (`n=64`) | `367.64` | `86.48` | `4.25x` |
| `small-high-max256+boundsCallback` (`n=200`) | `46.47` | `23.01` | `2.02x` |

Rule-9 CI test budget check (`packages/render/src/terrain/wasm.test.ts`):
- `[render-terrain-select-wasm] 1440p high max256 norm=0.0775ms (runnerFactor=3.13, 10xLimit=6.00ms)`

## Verification (run after final code edit)

- `node packages/render/src/terrain/wasm/build.ts --check` → `select-kernel.wasm: 4045 bytes (<= 4096)`
- `pnpm biome check --write ...` → `Checked 5 files in 47ms. No fixes applied.`
- `pnpm turbo run typecheck lint --affected` → `4 successful, 4 total` (`@arcward/render:typecheck`, `@arcward/render:lint`, `@arcward/web:typecheck`, `@arcward/web:lint` in `1.668s`)
- `pnpm --filter @arcward/render exec vitest run --project node` → `Test Files 125 passed (125)`, `Tests 809 passed (809)` (`src/terrain/wasm.test.ts (3 tests) 153ms`)
- `node tools/check/src/cli.ts` → `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`
- `pnpm --filter @arcward/web build` → `built in 615ms`

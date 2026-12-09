# Log — `perf(render/building,wasm)` (`#1902`)

**Tool / Model:** Antigravity (`[antigravity gemini-flash-next]`)
**Branch / Issue:** `antigravity/perf-render-building-wasm` · `Closes #1902`

## What Was Built

Added a synchronous, zero-import WAT/WASM kernel (`building-kernel.wasm`, **2,771 bytes <= 4,096 B**) to accelerate both per-frame shelter culling/bucketing/64B GPU instance packing (`packBuildingBatchInto` in `packages/render/src/building/batch.ts`) and procedural 5-part shelter mesh generation (`buildAllBuildingMeshes` in `packages/render/src/building/meshes.ts`), preserving a `workerd`-safe scalar TS fallback (`wasm.ts` + `setBuildingWasmDisabled`).

### Files Added / Changed
- `packages/render/src/building/wasm/building-kernel.wat` — linear-memory layout (`656,384` B+ outputs, `918,528` B+ mesh buffers), `pack_building_batch` (Float64 `deltaPosS` seam wrap, finite validation, `maxDistSq` radial cull, kind counts/prefix sums, 64B instance record packing with PBR clamp `[0.02, 0.65]`, weathering & sheltered bitflag masking), and `mesh_reset` / `mesh_set_base` / `mesh_push_prism` (outward CW face winding).
- `packages/render/src/building/wasm/build.ts` — `wat2wasm` build + `--check` verifier enforcing `<= 4,096 B` cap and emitting `bytes.ts`.
- `packages/render/src/building/wasm/building-kernel.wasm` & `packages/render/src/building/wasm/bytes.ts` — compiled `2,771 B` binary and embedded base64 module.
- `packages/render/src/building/wasm.ts` — synchronous `new WebAssembly.Module` loader (zero imports), Column-SoA marshaler up to `8,192` input / `4,096` visible parts, `buildAllBuildingMeshesWithWasm`, and `setBuildingWasmDisabled` test hook.
- `packages/render/src/building/batch.ts` & `packages/render/src/building/meshes.ts` — route through WASM fast path when active and within cap, falling back seamlessly to scalar TS otherwise.
- `packages/render/src/building/wasm.test.ts` — verifies binary header/imports/`build.ts --check` (gated on `hasWat2Wasm()`), full mesh vertex/index/range parity (`<= 1e-5`), batch packing parity across all ring presets + Great Ring seam + `Float32Array` `s` + `Uint16Array` `partKindId` + NaN/Inf + cap clamping, and Rule-9 `measureBudget` (`10x` ceiling, `0` raw `performance.now()`).

### Lesson Noted
During first parity verification, bitflag masking in WAT (`i32.and($flags & 64, bool01)`) evaluated `64 & 1 === 0`, zeroing `enclosed`/`sheltered` (`out[11]`). Normalizing flag checks with `(i32.ne (i32.and $flags MASK) 0)` resolved both `building.test.ts:153` and `wasm.test.ts` seam parity cleanly.

## Measurements (`Node v25.3.0`, Apple Silicon)

Measured via standalone script toggling `setBuildingWasmDisabled(true/false)` over `200` warmups + `25` median rounds (`40` calls/round for `pack`, `20` calls/round for `buildAllBuildingMeshes`):

| Workload | Scalar TS | WASM Kernel | Speedup |
| --- | --- | --- | --- |
| `pack(500, drawn=500)` | `10.28 us` | `6.96 us` | **`1.48x`** |
| `pack(1,024, drawn=1,024)` | `21.29 us` | `13.11 us` | **`1.62x`** |
| `pack(2,048, drawn=2,048)` | `78.55 us` | `51.36 us` | **`1.53x`** |
| `pack(4,096, drawn=4,096)` | `129.12 us` | `77.74 us` | **`1.66x`** |
| `buildAllBuildingMeshes()` | `44.39 us` | `6.42 us` | **`6.92x`** |

- Vitest `measureBudget`: `[render-building #1366] pack 1024 parts (drawn=1024): 0.0420 ms normalised=0.0420 ms (factor=1.00, real budget=0.250 ms)`; `[building-wasm] pack(2048): raw=0.0482 ms norm=0.0479 ms factor=1.10`.

## Checks

- `node packages/render/src/building/wasm/build.ts --check` — **PASS (`2,771 B <= 4,096 B`)**
- `pnpm exec biome check packages/render/src/building/` — **PASS (`10` files)**
- `pnpm --filter @arcward/render exec tsc --noEmit` — **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node` — **PASS (`125` files, `810` tests, `0` failures)**
- `node tools/check/src/cli.ts` — **PASS**
- `pnpm turbo run typecheck lint --affected` — **PASS (`4/4` tasks)**
- `pnpm --filter @arcward/web build` — **PASS (`1.61s`)**

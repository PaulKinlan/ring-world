# Log — `perf(render/water/tiles,wasm)` (`#1930`)

**Tool / Model:** Antigravity (`[antigravity gemini-flash-next]`)
**Branch / Issue:** `antigravity/perf-render-water-tiles-wasm` · `Closes #1930`

## What Was Built

Added a synchronous, zero-import WAT/WASM kernel (`tiles-kernel.wasm`, **2,577 bytes <= 4,096 B**) to accelerate both per-tile wet packing (`packWaterTileData` in `packages/render/src/water/tiles.ts`) and startup capillary-ripple texture + 9-level mipmap pyramid synthesis (`createWaterRippleTexture`), while preserving a `workerd`-safe scalar TS fallback (`packages/render/src/water/wasm.ts` + `setWaterTilesWasmDisabled`).

### Files Added / Changed
- `packages/render/src/water/wasm/tiles-kernel.wat` — static 8-page (`524,288 B`) linear-memory kernel implementing:
  - `pack_water_tile(stepM, hasFlow)`: 65x65 wet-sample scan, bounding-rect & `kindCounts` stats (`dominantKind`), 4-neighbor symmetric/one-sided surface gradient `slopeNorm`, dequantised `Int8` `waterFlow` (`q * 0.05` f64->f32), and 8-connected shoreline 1-ring bank-apron extrapolation (with `-20 m` dry collapse and non-finite `bed` -> `0` clamping).
  - `bake_water_ripples()`: deterministic `rippleCornerHash` periodic noise + analytical gradient mip0 (`256x256` RGBA8) and full `256 -> 1` 9-level mipmap box pyramid (`(c00+c10+c01+c11+2) >> 2`) contiguous in linear memory (`349,524 B`).
- `packages/render/src/water/wasm/build.ts` — `wat2wasm` build & `--check` script enforcing the `4,096 B` synchronous compilation limit and emitting `bytes.ts`.
- `packages/render/src/water/wasm/tiles-kernel.wasm` & `packages/render/src/water/wasm/bytes.ts` — compiled `2,577 B` binary and embedded base64 module.
- `packages/render/src/water/wasm.ts` — synchronous `new WebAssembly.Module` loader (zero imports), `packWaterTileDataWithWasm` (preserving sparse `minWetY..maxWetY` TS overlay for optional `opts.rapidsBoostAt`), `bakeWaterRippleMipsWithWasm`, and `setWaterTilesWasmDisabled`.
- `packages/render/src/water/tiles.ts` — wired `packWaterTileData` and `createWaterRippleTexture` to the WASM fast path with seamless TS fallback. Kept `pass.ts`, `water.wgsl`, `prepass.test.ts`, `packages/core`, and `pnpm-lock.yaml` untouched.
- `packages/render/src/water/wasm.test.ts` — verifies binary header/`<= 4,096 B`/`imports === []`, gated `build.ts --check`, parity across all 4 `synthetic.ts` scenarios (`river-bend`, `mirror-lake`, `stormy-sea`, `glow-marsh`) at quadtree levels `0` & `3` + seams + `rapidsBoostAt` + dry/NaN/missing-flow edge cases, 9-mip ripple texture parity (`<= 1` LSB), and Rule-9 `measureBudget` (`10x` CI ceiling, `0` raw `performance.now()`).

## Measurements (`Node v25.3.0`, Apple Silicon)

Measured via standalone script toggling `setWaterTilesWasmDisabled(true/false)` (`60` warmups + `25` median rounds; `20` warmups + `25` median rounds for `createWaterRippleTexture`):

| Workload | Scalar TS | WASM Kernel | Speedup |
| --- | --- | --- | --- |
| `pack(river-bend)` | `96.24 us` | `44.99 us` | **`2.14x`** |
| `pack(mirror-lake)` | `85.18 us` | `41.24 us` | **`2.07x`** |
| `pack(stormy-sea)` | `78.81 us` | `34.10 us` | **`2.31x`** |
| `pack(glow-marsh)` | `82.76 us` | `38.49 us` | **`2.15x`** |
| `createWaterRippleTexture(256+9mips)` | `2.753 ms` | `0.564 ms` | **`4.88x`** |

- Vitest `measureBudget`: `[water-tiles-wasm] pack=0.0267 ms, ripple=0.6138 ms (factor=2.60)`.

## Checks

- `node packages/render/src/water/wasm/build.ts --check` — **PASS (`2,577 B <= 4,096 B`)**
- `pnpm exec biome check packages/render/src/water/` — **PASS (`14` files)**
- `pnpm --filter @arcward/render exec tsc --noEmit` — **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node` — **PASS (`126` files, `820` tests, `0` failures)**
- `node tools/check/src/cli.ts` — **PASS**
- `pnpm turbo run typecheck lint --affected` — **PASS (`4/4` tasks)**
- `pnpm --filter @arcward/web build` — **PASS (`701ms`)**

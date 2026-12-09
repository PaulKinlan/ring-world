# 2026-12-09: `render/cloud-lightning` Zero-Import WAT/WASM Placement Kernel (`Refs #736, #3111`)

- **Tool / Model:** Antigravity (`render-trees`)
- **Branch:** `antigravity/perf-wasm-render-cloud-lightning-kernel` (off `0e7a344f`)
- **Scope:** Strictly `packages/render/src/cloud-lightning/{placement.ts,wasm/*}` and this log (`0` edits to `pass.ts`, `*.wgsl`, `packages/render/src/index.ts`, `packages/core`, or `pnpm-lock.yaml`).

## Summary of Changes

1. **Zero-import WAT/WASM Kernel ([cloud-lightning-kernel.wat](file:///packages/render/src/cloud-lightning/wasm/cloud-lightning-kernel.wat), `2,451 B` compiled [cloud-lightning-kernel.wasm](file:///packages/render/src/cloud-lightning/wasm/cloud-lightning-kernel.wasm)):**
   - Strictly `<= 4,096 B` synchronous compilation (`0` WASM imports), declaring static single-page linear memory `(memory (export "mem") 1 1)` (`65,536 B`, no dynamic memory growth).
   - Exports `mem`, `rebuildStormGrid() -> i32`, and `packCloudCells(cellCount, camS, camU, circM, minDistM, maxDistM) -> i32`.
   - Implements concentric `11 x 11` (`±5` cells, up to `121` cells) storm-grid scanning, 32-bit coordinate hashing (`$hashU32`, `$mixHashU32`), Option B window-strip exclusion (`pairs`, even `6` & odd `3` bands, `1.5%` angular margin + `halfWidthM`), capped O'Neill cylinder altitude ceiling (`<= 0.55 * R`), closest-cell cap eviction (`16` on `low`, `32` on `high`), scaled overflow-safe `hypot`, and warm-frame uniform/instance packing (`48 B` instance stride) directly into the linear backing buffer.
   - Clamps invalid counts (`<= 0` or `> 32`), non-positive `cellM`/`circM`, and non-finite inputs cleanly without trapping.

2. **Build, Bytes & Zero-Dependency Runtime ([build.ts](file:///packages/render/src/cloud-lightning/wasm/build.ts), [bytes.ts](file:///packages/render/src/cloud-lightning/wasm/bytes.ts), [runtime.ts](file:///packages/render/src/cloud-lightning/wasm/runtime.ts)):**
   - Pure-JS `B64_LOOKUP` (`Int16Array(128)`) decoder in `runtime.ts` with `0` `atob`/`Buffer` references anywhere in `runtime.ts` or `placement.ts`.
   - Degrades cleanly to an identically laid-out `ArrayBuffer(4_608)` pure-TS backing when `WebAssembly` is undefined or `WebAssembly.Module` throws, and supports runtime TS fallback toggling via `setForceCloudLightningTsFallback`.
   - Static layout: `0..63` `cfgI32[16]`, `64..255` `cfgF64[24]`, `256..511` `cellWorldS[32]`, `512..767` `cellWorldU[32]`, `768..1023` `cellDist2[32]`, `1024..2559` `cellProps[32*12]`, `2560..2623` `uniforms[16]`, `2624..4159` `instances[32*12]`.

3. **Zero-Allocation Placement Hook ([placement.ts](file:///packages/render/src/cloud-lightning/placement.ts)) & Unit/Parity Tests ([wasm.test.ts](file:///packages/render/src/cloud-lightning/wasm/wasm.test.ts)):**
   - `createCloudLightningScratch()` binds `uniforms`, `instances`, and `cellDist2` directly onto the WASM linear memory (or TS fallback `ArrayBuffer`), plus a preallocated `32`-slot `cells` pool synced in-place only on cache misses (`0` warm per-frame heap allocations).
   - `wasm.test.ts` (`6/6`) verifies `<= 4,096 B` (`2,451 B`), `0` imports, static 1-page memory (`65,536 B`), pure-JS base64 decoding, `resolveWat2Wasm() !== null`-guarded `build.ts --check`, bounds/`NaN` clamping, `0`-ULP `Uint32Array` & `Object.is` parity across open rings, `low`/`high` quality eviction, seam wraps, O'Neill Option B even (`6`) & odd (`3`) strips, interleaved scratches with mid-stream TS fallback toggles, `WebAssembly === undefined` / throwing `Module` fallback, and Rule-9 `measureBudget`.

## Verification & Measured Budgets

- `./node_modules/.bin/biome check --vcs-enabled=false packages/render/src/cloud-lightning` (`8` files): PASS (`0` fixes needed)
- `node packages/render/src/cloud-lightning/wasm/build.ts --check`: PASS (`2,451 B <= 4,096 B`, exact match with committed `.wasm` & `bytes.ts`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/cloud-lightning/`: **`2/2` files, `14/14` tests PASS**:
  - `wasm.test.ts`: `[cloud-lightning-wasm] warmPack: WASM=0.62 us (norm=0.62 us) vs TS=4.01 us (6.50x), coldRebuild: WASM=5.66 us (norm=5.66 us) vs TS=22.78 us (4.03x)` (second full-suite run: `warmPack: WASM=0.60 us vs TS=3.84 us (6.40x), coldRebuild: WASM=5.52 us vs TS=21.98 us (3.98x)`). Both well inside `0.05 ms` (`0.50 ms` CI) warm and `0.25 ms` (`2.50 ms` CI) cold budgets.
  - `pass.test.ts`: `[cloud-lightning] warm CPU packCloudLightningInto: normalised=0.0044 ms/frame` (full-suite run: `0.0018 ms/frame`, budget `0.15 ms`, 10x guard `1.5 ms`).
- `pnpm --filter @arcward/render exec vitest run --project node`: **`259/259` files, `1,591/1,591` tests PASS**
- `node tools/check/src/cli.ts`: **17/17 repo checks PASS**
- `pnpm --filter @arcward/web run build`: PASS (`built in 943ms`)

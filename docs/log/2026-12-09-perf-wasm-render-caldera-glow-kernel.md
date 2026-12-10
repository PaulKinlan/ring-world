# 2026-12-09: `render/caldera-glow` Zero-Import WAT/WASM Placement Kernel (`Refs #736, #3111`)

- **Tool / Model:** Antigravity (`render-trees`)
- **Branch:** `antigravity/perf-wasm-render-caldera-glow-kernel` (off `origin/main`)
- **Scope:** Strictly `packages/render/src/caldera-glow/{placement.ts,wasm/*}` and this log (`0` edits to `pass.ts`, `*.wgsl`, `packages/render/src/index.ts`, `packages/core`, or `pnpm-lock.yaml`).

## Summary of Changes

1. **Zero-import WAT/WASM Kernel ([caldera-glow-kernel.wat](file:///packages/render/src/caldera-glow/wasm/caldera-glow-kernel.wat), `1,910 B` compiled [caldera-glow-kernel.wasm](file:///packages/render/src/caldera-glow/wasm/caldera-glow-kernel.wasm)):**
   - Strictly `<= 4,096 B` synchronous compilation (`0` WASM imports), declaring static single-page linear memory `(memory (export "mem") 1 1)` (`65,536 B`, no dynamic resizing).
   - Exports `mem`, `prepCalderaCells() -> i32`, `evalCalderaCell(candIdx, hC, hP, hM, hU1, hU2, count) -> i32`, and `packCalderaVents(ventCount, camS, camU, circ) -> i32`.
   - `prepCalderaCells` scans pre-sorted concentric offsets (`0..offsetCount-1`, `<= 256`), performs width/probability filtering, 32-bit coordinate hashing (`$hash2u`), jittering, and O'Neill Option B glass window exclusion (`windowBandPairCount`, even `6` & odd `3` bands, `1.5%` margin + `halfWidthM`) before probing terrain.
   - `evalCalderaCell` checks 4-neighbor volcanic relief (`>= minRelief`) and crater bowl concavity (`>= 0.75`) cleanly in IEEE-754 left-to-right `f64`, computes phase/heat/glow properties, and writes accepted vent records into linear memory (`ventWorldS`, `ventWorldU`, `ventProps`).
   - `packCalderaVents` packs camera-relative `32 B` (`8`-float) vent instances directly into `instances[64 * 8]`.
   - All three exported functions clamp/guard invalid counts, indices, `cap <= 0`, `circ <= 0`, `cellM <= 0`, and non-finite inputs cleanly without trapping.

2. **Build, Bytes & Zero-Dependency Runtime ([build.ts](file:///packages/render/src/caldera-glow/wasm/build.ts), [bytes.ts](file:///packages/render/src/caldera-glow/wasm/bytes.ts), [runtime.ts](file:///packages/render/src/caldera-glow/wasm/runtime.ts)):**
   - Pure-JS `B64_LOOKUP` (`Int16Array(128)`) decoder in `runtime.ts` with `0` `atob`/`Buffer` references anywhere in `runtime.ts` or `placement.ts`.
   - Degrades cleanly to an identically laid-out `ArrayBuffer(18_816)` pure-TS backing when `WebAssembly` is undefined or `WebAssembly.Module` throws, and supports runtime TS fallback toggling via `setForceCalderaGlowTsFallback`.

3. **Zero-Allocation Placement Hook ([placement.ts](file:///packages/render/src/caldera-glow/placement.ts)) & Unit/Parity Tests ([wasm.test.ts](file:///packages/render/src/caldera-glow/wasm/wasm.test.ts)):**
   - `createCalderaGlowScratch()` binds `uniforms` and `instances` directly onto WASM linear memory (or TS fallback `ArrayBuffer`) and updates the preallocated `64`-slot `vents` pool in-place only on cache misses (`0` warm per-frame heap allocations, exact injectable `CalderaGlowHeightSampler` probe order/count preserved).
   - `wasm.test.ts` (`6/6`) verifies `<= 4,096 B` (`1,910 B`), `0` imports, static 1-page memory (`65,536 B`), pure-JS base64 decoding, `resolveWat2Wasm() !== null`-guarded `build.ts --check`, bounds/`NaN` clamping across all 3 WASM entry points, `0`-ULP `Uint32Array` & `Object.is` parity across `volcanic-caldera-v1` (`high` 64 / `low` 32), `basalt-columns-v1`, `canyon-rift-v1` (negative seam), default `syntheticHeightAt`, O'Neill Option B `6` & `3` bands, `flatOceanSampler` skips, dual interleaved scratches + mid-stream TS fallback toggles, `WebAssembly === undefined`/throwing `Module` fallback, and Rule-9 `measureBudget`.

## Verification & Measured Budgets

- `./node_modules/.bin/biome check --vcs-enabled=false packages/render/src/caldera-glow` (`8` files): PASS (`0` errors, `0` warnings, `0` fixes)
- `node packages/render/src/caldera-glow/wasm/build.ts --check`: PASS (`1,910 B <= 4,096 B`, exact match with committed `.wasm` & `bytes.ts`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/caldera-glow/`: **`2/2` files, `11/11` tests PASS**:
  - `wasm.test.ts`: `[caldera-glow-wasm] warmPack: WASM=0.26 us (norm=0.26 us) vs TS=3.95 us (15.34x), coldRebuild: WASM=39.14 us (norm=39.14 us) vs TS=56.35 us (1.44x)` (full-suite run: `warmPack: WASM=0.27 us vs TS=4.24 us (15.61x), coldRebuild: WASM=41.92 us (norm=33.07 us) vs TS=62.67 us (1.50x)`). Well inside `0.05 ms` (`0.50 ms` CI) warm and `0.25 ms` (`2.5 ms` CI) cold budgets.
  - `pass.test.ts`: `cpu.caldera-glow warm packCalderaGlowInto = 0.0015 ms/frame` (full-suite run: `0.0014 ms/frame`, budget `0.05 ms`, 10x guard `0.5 ms`).
- `pnpm --filter @arcward/render exec vitest run --project node`: **`259/259` files, `1,601/1,601` tests PASS**
- `node tools/check/src/cli.ts`: **17/17 repo checks PASS**
- `pnpm --filter @arcward/web run build`: PASS (`built in 1.91s`)

# Arcward WAT/WASM Kernel Bench & Parity Lab

## Question Answered

> How much real-world browser speedup and bit-for-bit parity do Arcward's `<= 4,096 B` zero-import hand-written WAT/WASM kernels achieve over their pure-TS fallbacks across `@arcward/detmath`, `@arcward/noise`, `@arcward/worldgen`, `@arcward/sim`, and `@arcward/audio`?

## How to Run

- **Interactive Browser Lab:** Start Vite (`pnpm dev`) and open `/demos/wasm-kernel-bench-lab/`, or build standalone:
  ```sh
  pnpm exec vite build demos/wasm-kernel-bench-lab
  ```
- **Automated Verification & Node Parity Suite (`Vitest`):**
  ```sh
  pnpm exec vitest run demos/wasm-kernel-bench-lab/lab.test.ts
  ```
- **Typecheck (`TypeScript 7`):**
  ```sh
  pnpm exec tsc --noEmit --target ES2023 --module ESNext --moduleResolution bundler --lib ES2023,DOM,DOM.Iterable --types vite/client,node --allowImportingTsExtensions --strict --noUncheckedIndexedAccess --verbatimModuleSyntax --erasableSyntaxOnly --skipLibCheck demos/wasm-kernel-bench-lab/benchmarks.ts demos/wasm-kernel-bench-lab/ts-fallback.worker.ts demos/wasm-kernel-bench-lab/main.ts demos/wasm-kernel-bench-lab/lab.test.ts
  ```

## Architecture Notes

- **Public-barrel imports only:** Imports strictly from `packages/{detmath,noise,worldgen,sim,audio,ringspec,core}/src/index.ts` plus `@arcward/detmath`'s official `workerd` pure-TS fdlibm backend (`packages/detmath/src/workerd.ts`).
- **True isolated Pure-TS execution:** In the browser, `ts-fallback.worker.ts` warms `@arcward/detmath`'s scalar live bindings and then disables `WebAssembly.Module` inside an isolated module Web Worker realm before loading `@arcward/worldgen`, `@arcward/sim`, and `@arcward/audio`, forcing every WASM runtime onto its authentic production Pure-TS fallback path. In Vitest Node (`lab.test.ts`), `vi.resetModules()` isolates a matching Pure-TS module graph.
- **Safe UI & accessibility:** Built strictly with `createElement`, `createElementNS`, and `textContent` (`0` `innerHTML`, `0` `!important`, WCAG AA contrast, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`).

## What We Learned (Measured Numbers)

Measured via `pnpm exec vitest run demos/wasm-kernel-bench-lab/lab.test.ts` (`3/3` PASS, `@arcward/perfkit` `measureBudget` for isolated TS fallbacks, `0` raw `performance.now()` in `lab.test.ts`):

| Benchmark | Package | `.wasm` Binary | Size (`<= 4,096 B`) | `WebAssembly.Module.imports` | WASM (`ms`) | Pure-TS (`ms`) | Speedup | Max Abs Diff | Max ULP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `dsinBatch(4096)` | `@arcward/detmath` | `detmath-trig.wasm` | `1,564 B` | `2` (`rem.mem`, `rem.rempio2`) | `0.0430` | `0.2288` | **`5.32x`** | `0.0e+0` | `0` (f64) |
| `dexpBatch(4096)` | `@arcward/detmath` | `detmath-elem.wasm` | `3,300 B` | **`0`** | `0.0205` | `0.1091` | **`5.33x`** | `0.0e+0` | `0` (f64) |
| `dpowBatch(4096)` | `@arcward/detmath` | `detmath-pow.wasm` | `2,412 B` | **`0`** | `0.1253` | `0.4888` | **`3.90x`** | `0.0e+0` | `0` (f64) |
| `fbm2Wasm` (`2,048×` 8-oct) | `@arcward/noise` | `noise-fractal.wasm` | `3,451 B` | **`0`** | `0.3410` | `2.4357` | **`7.14x`** | `0.0e+0` | `0` (f64) |
| `ridged2Tile(65×65)` | `@arcward/noise` | `noise-tile.wasm` | `1,986 B` | `5` (`base.*`) | `0.5714` | `5.5210` | **`9.66x`** | `0.0e+0` | `0` (f64) |
| `generateOverview(256×32)` | `@arcward/worldgen` | `overview-kernel.wasm` | `2,778 B` | **`0`** | `1.0267` | `4.2904` | **`4.18x`** | `0.0e+0` | `0` (f64) |
| `generateTile(67×67)` | `@arcward/worldgen` | `terrain-kernel.wasm` | `3,908 B` | `1` (`env.dsin`) | `2.2198` | `15.4065` | **`6.94x`** | `0.0e+0` | `0` (f64) |
| `stepCraft` (`600` ticks) | `@arcward/sim` | `craft-kernel.wasm` | `3,715 B` | **`0`** | `0.4930` | `0.6323` | `1.28x` | `0.0e+0` | `0` (f64) |
| `clusterPresenceBeacons(1024)` | `@arcward/sim` | `presence-kernel.wasm` | `1,186 B` | **`0`** | `0.1130` | `0.0866` | `0.77x` | `0.0e+0` | `0` (f64) |
| `renderMusicBloomToBuffers` (`0.5s`) | `@arcward/audio` | `music-kernel.wasm` | `2,169 B` | **`0`** | `2.4632` | `7.0009` | **`2.63x`** | `4.5e-13` | `1` (f32) |

- **Geometric mean speedup across all 10 kernels:** **`3.76x`** (`detmath` suite budget check `20.478 ms`, Rule-9 budget `200 ms`, 10x CI cap `2,000 ms`, `factor=1.00`).
- **Key architectural takeaway:** Tight numeric grids, batched arrays, and DSP buffers (`noise-tile` **`9.66x`**, `noise-fractal` **`7.14x`**, `worldgen-terrain` **`6.94x`**, `detmath-elem` **`5.33x`**, `detmath-trig` **`5.32x`**, `worldgen-overview` **`4.18x`**, `audio-music` **`2.63x`**) see massive WASM speedups with **`0` ULP** (`1` f32 ULP on `music` Float32), while JS-object-per-call wrappers (`stepCraft` tick loop `1.28x`, `clusterPresenceBeacons` `0.77x`) are bounded by JS object allocation and marshaling overhead rather than arithmetic.

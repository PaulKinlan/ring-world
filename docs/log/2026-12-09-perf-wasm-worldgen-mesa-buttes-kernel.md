# 2026-12-09 — Zero-Import WAT/WASM L0 Terrain Kernel: `mesa-buttes-v1`

- **Agent:** `antigravity` (`player-controller`, `gemini-4-neon-high`)
- **Branch:** `antigravity/perf-wasm-worldgen-mesa-buttes-kernel`
- **Issue links:** `Refs #736`, `Refs #2219`
- **Scope:** `packages/worldgen/src/generators/mesa-buttes-wasm/*` + minimal hook in `packages/worldgen/src/generators/mesa-buttes-v1.ts` (`0` edits to `registry.ts`, `public.ts`, `wasm/`, `packages/core`, or `pnpm-lock.yaml`).

## Kernel Design & Invariants

- **Binary:** `packages/worldgen/src/generators/mesa-buttes-wasm/mesa-buttes-kernel.wasm` — **`2,964 bytes`** (`<= 4,096 B` synchronous main-thread compilation budget), **`0` WASM imports**, static `2`-page linear memory (`131,072 B`, **`0` `memory.grow`**).
- **Algorithms (0-ULP bit-exact `f64` parity with pure-TS `mesaGenerateTile`):**
  1. Separable per-octave 2D periodic gradient noise pass (`$accumField`) evaluating `macroFbm`, `desertRippleH`, 1-octave `broadFbm`, and 1-octave `broadRidge` with 67-column precomputation and register-cached lattice gradients across same-cell spans.
  2. Pure-WAT fdlibm `$dcosSmall` (146-bit 3-stage Cody-Waite reduction + degree-14 cosine / degree-13 sine kernels matching `@arcward/detmath`'s `dcos` bit-for-bit across all finite `|x| <= 16`, covering `uNorm * 6 + macroFbm * 2` in `[-8, +8]`).
  3. Static 2-page buffer reuse: `OUT_HEIGHTS` (`f32`, 4 bytes/sample) monotonically overwrites already-consumed `BUF_MACRO` (`f64`, 8 bytes/sample) at `16384 + idx * 4 <= 16384 + idx * 8`, while `OUT_MAT` (`u8`) occupies a disjoint tail region (`126464..130688`).
- **Runtime & Fallback (`runtime.ts`):**
  - Pure-JS `atob`-free `B64_LUT` decoder safe in Node, browsers, and Cloudflare Workers.
  - Synchronous `new WebAssembly.Module` + `new WebAssembly.Instance(mod, {})` with automatic transparent fallback to pure-TS when `WebAssembly === undefined`, compilation is disallowed, or inputs/octaves are outside guarded bounds.
  - Copies fresh standalone `Float32Array` and `Uint8Array` buffers per call (zero WASM linear-memory aliasing).
  - Preserves existing `wrappedTs` computation in `mesa-buttes-v1.ts` so WASM and pure-TS stay `0`-ULP identical.

## Verification

- `node packages/worldgen/src/generators/mesa-buttes-wasm/build.ts --check`: PASS (`2,964 bytes <= 4,096`).
- `pnpm exec biome check packages/worldgen/src/generators/mesa-buttes-wasm/ packages/worldgen/src/generators/mesa-buttes-v1.ts`: `5` files clean (`0` warnings/errors).
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: `0` errors.
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/mesa-buttes-wasm/wasm.test.ts src/generators/mesa-basalt.test.ts src/generators/generators.test.ts`: `3/3` files, `11/11` tests PASS (`0`-ULP `Uint32Array` bit-exact `heights`, exact `material`, `<= 1e-12` `minH`/`maxH` across `small`/`bishop`/`great` open rings, `s = 0 / C` seams, `L0..L12`, `islandThree`/`islandThreeBanded` cylinders, `-0`, `NaN radiusM`, `zeroOct`, `RangeError`, buffer independence, `WebAssembly === undefined`).
- **Measured L0 tile CPU (`@arcward/perfkit` `measureBudget`, Rule-9 `10x` cap `20 ms`, real budget `2 ms`):**
  - WASM: **`0.393 ms`** (`normalisedMs = 0.393 ms`, `runnerFactor = 1.00`) vs pure-TS **`8.316 ms`** (**`~21.2x`** speedup).
- `node tools/check/src/cli.ts`: verified post-log.
- `pnpm --filter @arcward/web run build`: verified post-log.

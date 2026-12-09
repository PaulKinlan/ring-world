# Session log — 2026-12-09 `perf-wasm-render-volcanic-embers-kernel`

- **Agent:** `[antigravity gemini-flash-next]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/perf-wasm-render-volcanic-embers-kernel`
- **Issue:** `Refs #736, #2893` (Paul Request `#13`)

## What was built

- Added a synchronous zero-import 1-page (`64 KiB` fixed linear memory) WAT/WASM placement kernel in `packages/render/src/volcanic-embers/wasm/`:
  - `volcanic-embers-kernel.wat` / `volcanic-embers-kernel.wasm` (**`822 B`** <= `4,096 B` sync cap, `0` WASM imports, exports `mem` and `packEmbers`): computes wrap-safe `ds` (`floorMod(worldS - camS + 0.5 * C, C) - 0.5 * C`), `du`, AABB + radial distance culling (`<= 448 m`), bidirectional `smoothstep` attenuation, and packs 32-byte GPU instance records (`Float32Array`) bit-identically (`0`-ULP `Uint32Array` parity).
  - `build.ts` + generated `bytes.ts`: compiles `.wat -> .wasm`, enforces zero imports and `<= 4,096 B`, generates inline base64 bytecode, and supports `--check` (guarded on `resolveWat2Wasm() !== null`).
  - `index.ts`: pure-JS `B64_LUT` decoder (`atob`-free), `wasmCacheGen`-keyed SoA caching (zero SoA copies on warm same-scratch frames), and transparent `null` / `-1` fallback when `WebAssembly` is missing or blocked (`CSP`/`workerd`).
  - `volcanic-embers.test.ts`: validates `<= 4,096 B` cap, zero imports, disk `.wasm` == `bytes.ts`, `atob`-free decoding, `WebAssembly` missing/throwing fallback, `0`-ULP `Uint32Array` parity across caldera/seam/unclosed/O'Neill Option B even & odd/dual-scratch cases, and Rule-9 constant 10x `measureBudget` ceiling.
- Minimal hook in `packages/render/src/volcanic-embers/placement.ts`: added SoA buffers + `wasmCacheGen` on `VolcanicEmbersScratch`, exported `packVolcanicEmbersIntoTs`, and wired `packVolcanicEmbersInto` to execute the WASM kernel with seamless TS fallback (`0` edits to `pass.ts`, `volcanic-embers.wgsl`, `index.ts`, or `packages/core`).

## Verification

- `node packages/render/src/volcanic-embers/wasm/build.ts --check`: PASS (`822 B <= 4096 B`)
- `pnpm exec biome check packages/render/src/volcanic-embers`: PASS (`8` files)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/volcanic-embers/`: PASS (`2` files, `7` tests; warm pack `224` embers `normalised=0.00152 ms/frame`)
- `node tools/check/src/cli.ts`: PASS (`16/16` checks)
- `pnpm --filter @arcward/web run build`: PASS (`1,724` modules transformed, `1.44s`)

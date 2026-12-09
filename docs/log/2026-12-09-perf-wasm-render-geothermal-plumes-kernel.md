# Session Log — 2026-12-09 — WAT/WASM placement kernel for `geothermal-plumes` (`#736`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-wasm-render-geothermal-plumes-kernel` (from `origin/main` `ec7da014`)
- **Refs:** `#736`

## Summary

Added a hand-written `2,376 B <= 4,096 B` zero-import static single-page (`65,536 B`, `0 memory.grow`) synchronous WAT/WASM geothermal vent culling & rising puff packing kernel (`geothermal-plumes-kernel.wasm`) for `packages/render/src/geothermal-plumes/placement.ts`, with Cody-Waite octant-reduced trig (`detTrig` / `$trig`), pure-JS `B64_LUT` (`atob`-free), automatic pure-TS fallback (`packGeothermalPlumesIntoTs`), zero per-frame allocations, and `0`-ULP `Uint32Array` parity across open rings, Great Ringworld, and O'Neill Option A/B cylinders.

## Files

- `packages/render/src/geothermal-plumes/wasm/geothermal-plumes-kernel.wat`: hand-written WAT module exporting `mem` (`1` page), `evalVent`, and `emitPlume`.
- `packages/render/src/geothermal-plumes/wasm/geothermal-plumes-kernel.wasm`: compiled binary (`2,376 B`).
- `packages/render/src/geothermal-plumes/wasm/build.ts`: `wat2wasm` builder + `--check` gate (skips cleanly when `wat2wasm` is unavailable).
- `packages/render/src/geothermal-plumes/wasm/bytes.ts`: generated base64 module (`2,376 B`).
- `packages/render/src/geothermal-plumes/wasm/index.ts`: pure-JS `B64_LUT` decoder, singleton runtime cache with pre-allocated `Float64Array`/`Int32Array` header/candidate views and `outInstances` view (`GEOTHERMAL_PLUMES_WASM_MAX_PUFFS = 1024`), plus test fallback/reset hooks.
- `packages/render/src/geothermal-plumes/wasm/wasm.test.ts`: structural checks (`<= 4,096 B`, zero imports, 1-page static memory, `atob`-free decode, `build.ts --check`), `WebAssembly === undefined` / oversized-scratch pure-TS fallback tests, `0`-ULP `Uint32Array` parity across open rings, Great Ringworld (`942,477,796,076 m`), O'Neill Option A/B (`bands = 0, 3, 4, 6`), seam wraps, `reducedMotion`/`NaN`/`-0`/submerged edge cases, and Rule-9 `@arcward/perfkit` `measureBudget`.
- `packages/render/src/geothermal-plumes/placement.ts`: minimal hook routing `packGeothermalPlumesInto` through `geothermal-plumes-kernel.wasm` via shared `packGeothermalPlumesCore` with `packGeothermalPlumesIntoTs` fallback (`0` edits to `pass.ts`, `*.wgsl`, `index.ts`, `public.ts`, or `packages/core`).

## Measurements & Checks

- `node packages/render/src/geothermal-plumes/wasm/build.ts --check`: passed (`2,376 B <= 4,096 B`).
- `pnpm exec biome check packages/render/src/geothermal-plumes/placement.ts packages/render/src/geothermal-plumes/wasm/`: `Checked 5 files`, `No fixes applied`.
- `pnpm --filter @arcward/render exec tsc --noEmit`: `0` errors.
- `pnpm --filter @arcward/render exec vitest run --project node src/geothermal-plumes/`: `2/2` files, `8/8` tests passed (`[geothermal-plumes-wasm] wasm=0.0282 ms (norm=0.0282 ms, factor=1.00) vs ts=0.0400 ms` vs `2.5 ms` Rule-9 `10x` cap).
- `node tools/check/src/cli.ts`: `16/16` repo checks passed.
- `pnpm --filter @arcward/web run build`: `1,764` modules transformed, built in `1.18s`.

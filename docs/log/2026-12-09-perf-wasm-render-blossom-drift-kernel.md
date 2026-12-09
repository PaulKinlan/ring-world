# Session Log — 2026-12-09 — WAT/WASM placement kernel for `blossom-drift` (`#736`, `#2873`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-wasm-render-blossom-drift-kernel` (from `origin/main` `dff31f7d`)
- **Refs:** `#736`, `#2873`

## Summary

Added a zero-import, static single-page (`65,536 B`, `0 memory.grow`) synchronous WAT/WASM placement kernel (`blossom-drift-kernel.wasm`, `1,864 B <= 4,096 B`) for `packages/render/src/blossom-drift/placement.ts`, accelerating cold cell anchor generation (`i64` SplitMix64 hashing without `BigInt` heap allocations) and visible instance packing while preserving 0-ULP bit-exact `Uint32Array` parity, zero per-frame allocations on warm frames, and automatic pure-TS fallback (`packBlossomDriftIntoTs`).

## Files

- `packages/render/src/blossom-drift/wasm/blossom-drift-kernel.wat`: hand-written WAT module exporting `mem` (`1` page), `beginRebuild`, `isWindowStrip`, `emitCell`, and `packVisible`.
- `packages/render/src/blossom-drift/wasm/blossom-drift-kernel.wasm`: compiled binary (`1,864 B`).
- `packages/render/src/blossom-drift/wasm/build.ts`: `wat2wasm` builder + `--check` gate (skips cleanly when `wat2wasm` is not installed).
- `packages/render/src/blossom-drift/wasm/bytes.ts`: generated base64 module (`1,864 B`).
- `packages/render/src/blossom-drift/wasm/index.ts`: pure-JS `B64_LUT` decoder (`atob`-free), singleton runtime cache, pre-allocated SoA typed-array views (`BLOSSOM_DRIFT_WASM_MAX_CAP = 512`), and test fallback/reset hooks.
- `packages/render/src/blossom-drift/wasm/wasm.test.ts`: structural validation (`<= 4,096 B`, zero imports, static 1-page memory, `atob`-free decode, `build.ts --check`), `WebAssembly === undefined` / oversized-cap TS fallback tests, `0`-ULP `Uint32Array` / `BigUint64Array` parity across open rings, Great Ringworld seams (`942,477,796,076 m`), O'Neill Option A/B presets (`bands = 0, 3, 4, 6`), multi-scratch switching, `NaN`/`-0`/`C <= 0`/negative-seed edge cases, and Rule-9 `10x` `@arcward/perfkit` `measureBudget` tests.
- `packages/render/src/blossom-drift/placement.ts`: minimal hook routing `packBlossomDriftInto` through `blossom-drift-kernel.wasm` with pure-TS fallback `packBlossomDriftIntoTs` (`0` edits to `pass.ts`, `*.wgsl`, `index.ts`, `public.ts`, or `packages/core`).

## Measurements & Checks

- `node packages/render/src/blossom-drift/wasm/build.ts --check`: passed (`1,864 B <= 4,096 B`).
- `pnpm exec biome check packages/render/src/blossom-drift/placement.ts packages/render/src/blossom-drift/wasm/`: `Checked 5 files`, `No fixes applied`.
- `pnpm --filter @arcward/render exec tsc --noEmit`: `0` errors.
- `pnpm --filter @arcward/render exec vitest run --project node src/blossom-drift/`: `2/2` files, `9/9` tests passed:
  - `pass.test.ts`: `4/4` (`[blossom-drift] CPU warm pack: ms=0.0429 normalised=0.0429 (factor=1.00)` vs Rule-9 10x cap `2.5 ms`).
  - `wasm.test.ts`: `5/5` (`[blossom-drift-wasm] warm: wasm=0.0256 ms (norm=0.0256 ms) vs ts=0.0143 ms; cold: wasm=0.0327 ms (norm=0.0327 ms) vs ts=0.2895 ms` vs Rule-9 10x caps `2.5 ms` warm / `5.0 ms` cold).
- `node tools/check/src/cli.ts`: `16/16` repo checks passed.
- `pnpm --filter @arcward/web run build`: `1,724` modules transformed, built in `1.12s`.

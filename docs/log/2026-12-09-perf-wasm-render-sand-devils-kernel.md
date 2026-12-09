# Session log — 2026-12-09 `perf-wasm-render-sand-devils-kernel`

- **Agent:** `[antigravity gemini-flash-next]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/perf-wasm-render-sand-devils-kernel`
- **Issue:** `Refs #736` (Paul Request `#13`)

## What was built

- Added a synchronous zero-import 1-page (`64 KiB` fixed linear memory) WAT/WASM placement kernel in `packages/render/src/sand-devils/wasm/`:
  - `sand-devils-kernel.wat` / `sand-devils-kernel.wasm` (**`624 B`** <= `4,096 B` sync cap, `0` WASM imports, exports `mem` and `packSandDevils`): computes wrap-safe `relS` (`floorMod(aS - wrappedCamS, C)` with `0.5 * C` signed wrap), `relU`, radial `<= maxR2` filtering, and packs 48-byte GPU instance descriptors (`Float32Array`) bit-identically (`0`-ULP `Uint32Array` parity).
  - `build.ts` + generated `bytes.ts`: compiles `.wat -> .wasm`, enforces zero imports and `<= 4,096 B`, generates inline base64 bytecode, and supports `--check` (guarded on `resolveWat2Wasm() !== null`).
  - `index.ts`: pure-JS `B64_LUT` decoder (`atob`-free), `wasmCacheGen`-keyed SoA caching (zero anchor copies on warm same-scratch frames), and transparent `-1` fallback when WASM is missing/blocked (`CSP`/`workerd`) or `anchorCount > 256`.
  - `sand-devils.test.ts`: validates `<= 4,096 B` cap, zero imports, `.wasm` == `bytes.ts`, `atob`-free decoding, missing/CSP/capacity fallback, `0`-ULP `Uint32Array` parity across seam wraps / O'Neill Option B even & odd / radial culls / dual-scratch switching, and Rule-9 constant `10x` `measureBudget` ceiling.
- Minimal hook in `packages/render/src/sand-devils/placement.ts`: added `wasmCacheGen` on `SandDevilsScratch`, exported `packSandDevilsIntoTs`, and wired `packSandDevilsInto` to invoke `tryPackSandDevilsInstancesWasm` with transparent pure-TS fallback (`0` edits to `pass.ts`, `sand-devils.wgsl`, `index.ts`, or `packages/core`).

## Verification

- `node packages/render/src/sand-devils/wasm/build.ts --check`: PASS (`624 B <= 4096 B`)
- `pnpm exec biome check packages/render/src/sand-devils`: PASS (`8` files)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/sand-devils/`: PASS (`2` files, `8` tests; warm pack `64` anchors `normalised=0.00039 ms/frame`)
- `node tools/check/src/cli.ts`: PASS (`16/16` checks)
- `pnpm --filter @arcward/web run build`: PASS (`1,742` modules transformed, `1.19s`)

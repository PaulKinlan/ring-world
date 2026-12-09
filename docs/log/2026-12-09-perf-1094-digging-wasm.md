# 2026-12-09 — Hand-written WAT/WASM Naive Surface Nets kernel (`Closes #1094`)

- **Agent:** `[antigravity gemini-4-neon-xhigh]`
- **Branch:** `antigravity/perf-1094-digging-wasm`
- **Issue:** `Closes #1094`

## Scope (`8` files — strictly `packages/render/src/digging/**` + log)

- `packages/render/src/digging/wasm/surface-nets.wat`: Hand-written WebAssembly Text Naive Surface Nets kernel implementing:
  - `pass1`: `memory.fill` `-1` init on `cellVertex`, 7-cell SWAR `i64` sign-bit fast-skip for `Int8Array` (`step === 1, sign === 1`) with sliding-window `rightMask` & pointer increment along `+s`, `Float32Array` sliding-window path, exact `f64` 12-edge zero-crossing averaging, overflow-safe `f64` trilinear gradient normal & JS-exact `encodeSnorm8` (`floor(clamp(v, -1, 1) * 127 + 0.5)`), `pickCellMaterial` with `foundationMaterialId` priority, and `f64` chunk bounds.
  - `pass2`: `cellVertex[cHU + cs] < 0` O(1) empty-cell skip across the half-open edge lattice (since all 3 edges `+s`, `+u`, `+h` share cell `(cs, cu, ch)`), exact `f64` shortest-diagonal quad triangulation and `areaSq > 1e-18` degenerate triangle filtering, returning `-1` cleanly on index-buffer overflow so the host grows memory once and retries.
- `packages/render/src/digging/wasm/surface-nets.wasm`: Compiled binary (`4,087 bytes <= 4,096 B` synchronous main-thread compilation limit).
- `packages/render/src/digging/wasm/build.ts`: Compiles `.wat` -> `.wasm` via `wat2wasm`, enforces `WebAssembly.validate` and `<= 4,096 B`, generates `bytes.ts`, and supports `--check`.
- `packages/render/src/digging/wasm/bytes.ts`: Generated base64 module bytes (`SURFACE_NETS_WASM_B64`).
- `packages/render/src/digging/wasm/runtime.ts`: Lazy synchronous `WebAssembly.Module` + `Instance` loader with `try/catch` graceful fallback (`null` in restricted runtimes), cached linear-memory typed-array views, zero steady-state allocations, and isolated per-`DigMesherScratch` output copies.
- `packages/render/src/digging/surface-nets.ts`: Routes `meshDensityChunk` through the WASM fast path when `untouchedFaces === 0 || heightAt === undefined`, retaining `meshDensityChunkTs` as graceful fallback, border-snap handler, and bit-exact parity oracle.
- `packages/render/src/digging/surface-nets.test.ts`: Added exhaustive bit-exact WASM vs TS parity tests covering `32^3` noisy `Int8Array` + foundation flag, `Float32Array` cavity, negative polarity (`positiveIsSolid: false`, including `-128`), `subsample: 2` far LOD, dense `16^3` 3D checkerboard (index overflow-grow path), uniform solid/air chunks, and independent `DigMesherScratch` isolation.

## Measurements (`32^3` noisy chunk, Apple Silicon)

| Mode | Time | Speedup vs Baseline | Target |
| --- | --- | --- | --- |
| TS baseline (`origin/main@114cc169`, `surface-nets.test.ts` `measureBudget`) | `1.571 ms` (`runnerFactor = 1.00`) | `1.00x` | `< 0.35 ms` |
| WAT/WASM (`surface-nets.test.ts` `measureBudget`, `4,087 B`) | **`0.273 ms`** (`0.273 ms` norm, `runnerFactor = 1.00`) | **`5.75x`** | `< 0.35 ms` |
| WAT/WASM steady-state vs warmed TurboFan TS (50 rounds) | **`0.195 ms`** vs `0.5645 ms` (`0` bit diffs across `2,204` verts / `12,402` indices) | **`2.89x` vs warm TS** | `< 0.35 ms` |
| `pass.browser.test.ts` 64-chunk warm frame CPU (Chromium WebGPU) | **`0.095 ms`** (`0.095 ms` norm, `runnerFactor = 1.00`) | — | `< 0.5 ms` |

## Verification

- `node packages/render/src/digging/wasm/build.ts --check` — PASS (`surface-nets.wasm: 4087 bytes <= 4096`)
- `pnpm --filter @arcward/render exec vitest run --project node src/digging/surface-nets.test.ts src/digging/pass.test.ts src/digging/atlas-pool.test.ts` — `3/3` (`22/22` PASS)
- `pnpm --filter @arcward/render exec vitest run --project node` — `96/96` files, `613/613` tests PASS (`3.72 s`; `32^3` noisy chunk `best=0.259 ms`, `0.259 ms` norm, `runnerFactor = 1.00`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/digging/pass.browser.test.ts` — `1/1` (`4/4` PASS, `1.39 s`)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm turbo run typecheck lint --affected` — `4/4` PASS (`@arcward/render` `354` files `0`, `@arcward/web` `197` files `0`)
- `pnpm --filter @arcward/web build` — `465` modules transformed, built in `645 ms`

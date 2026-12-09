# 2026-12-09 — Perf: Zero-Import WAT/WASM Kernel for `render/sky-flocks` Placement (`Refs #736`)

- **Agent:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/perf-wasm-render-sky-flocks-kernel`
- **Issue:** `Refs #736` (CPU hot-loop WAT/WASM acceleration for `packages/render/src/sky-flocks/placement.ts` landed by `#2638`)

## Design & Implementation

1. **`packages/render/src/sky-flocks/wasm/flocks-kernel.wat` (`3,545 B <= 4,096 B`, `0` WASM imports, static `1`-page `64 KiB` memory / `0` `memory.grow`)**
   - Two-phase zero-allocation architecture keeping arbitrary JS `SkyFlockGroundSampler` callbacks intact while moving both the cell-grid scan and the per-bird trig/packing inner loop into WebAssembly:
     - `gather_flock_candidates`: scans `(duCell, dsCell)` around camera, precomputes per-row/per-cell hash base (`seed ^ (cu * 0x85ebca77) ^ (cs * 0x9e3779b1)`), enforces the `0.34` spawn gate, `halfSafeW` rim band, even-ring opposite-seam dedup, Option B O'Neill glass window-strip exclusion (`isOneillWindowStrip`), exact IEEE-754 `$fmod`/`$floorMod`/`$deltaAlong` (`TILE_BASE_M = 64`), range gate, and frustum cone cull; writes up to `320` surviving candidate flocks (`48 B` each) into static linear memory.
     - `pack_flock_birds_range`: evaluates altitude caps (`Math.min(700, Math.max(90, R * 0.42))`), orbit phase/omega, shared 3-piece Cody-Waite + fdlibm `__kernel_sin`/`__kernel_cos` (`<= 0.51 ULP` error), smoothstep distance fade, plumage palettes (from static 96-byte `(data)` table), and writes `12` `f32` attributes (`48 B`) per bird (up to `960` birds/batch) into static linear memory.
2. **`packages/render/src/sky-flocks/wasm/build.ts` & `bytes.ts` & `flocks-kernel.wasm`**
   - Compiles `.wat -> .wasm` via `wat2wasm`, enforces `<= 4,096 B` synchronous cap and `0` WASM imports via `WebAssembly.Module.imports`, emits `bytes.ts`, and supports `--check` (exiting cleanly when `wat2wasm` is absent on CI).
3. **`packages/render/src/sky-flocks/wasm/runtime.ts`**
   - Pure-JS `B64_LUT` `atob`-free decoder (`decodeSkyFlocksWasmB64`), pre-allocated typed views over the static 1-page `WebAssembly.Memory` (zero per-call heap allocations), adaptive flock batching (`Math.floor((remaining - 1) / 16) + 1` for `remaining <= 960` and `60` flocks = `960` birds for `remaining > 960`) preserving exact `groundSampler` call count and ordering with zero mid-flock truncation, and automatic `null` fallback to pure TS when `WebAssembly` is unavailable or `|orbitTimeS| > 1e7` / astronomical coordinates `>= 1e100`.
4. **`packages/render/src/sky-flocks/placement.ts`**
   - Minimal wiring: preserved pure-TS reference as `packSkyFlocksIntoTs` (guarding `Number.isFinite(ring.radiusM)` consistently on cylinders) and routed `packSkyFlocksInto` through `packSkyFlocksWasm` with seamless automatic TS fallback.
5. **`packages/render/src/sky-flocks/wasm/wasm.test.ts`**
   - Validates `3,545 B <= 4,096 B`, `0` imports, `65,536 B` static memory, `Buffer.compare === 0` against committed `.wasm`, `wat2wasm`-guarded `--check`, `globalThis.atob = undefined`, `globalThis.WebAssembly = undefined` fallback, `0` Float32 bit diffs (`Uint32Array` bitwise equality) + exact `groundSampler` call-sequence parity across Open Ringworld, Great Ringworld (`942,477,796,076 m`), O'Neill Option A & Option B (`bands: 6` window-strip exclusion + altitude caps + `90 m` tight-drum floor), wrap seams (`s = 0 / C`, negative `s`), even-ring dedup (`cellsAround = 1, 2, 3, 4, 8`), batch limits (`1..1200`), `-0`/`NaN`/`±Infinity`, hostile `groundSampler`, `1e10` huge-time fallback, 32-trial deterministic fuzz sweep, and Rule-9 `@arcward/perfkit` `measureBudget` caps (zero ratio assertions, zero raw `performance.now()`).

## Verification & Measurements

- `node packages/render/src/sky-flocks/wasm/build.ts --check` — PASS (`3,545 B <= 4,096 B`, `0` imports)
- `pnpm exec biome check packages/render/src/sky-flocks/` — PASS (`9/9` files, `0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-flocks/` — PASS (`2/2` files, `10/10` tests):
  - `16x pack (3.2 km, O'Neill Option B, constGround)`: `WASM = 0.2913 ms` (`0.018 ms/call`, `norm = 0.2913 ms < 8.0 ms`) vs `TS = 0.4695 ms` (`0.029 ms/call`, `runner = 1.00`) — **`1.61x`** faster
  - `pass.test.ts` real `syntheticHeightAt` CPU pack: `0.0615 ms` baseline -> **`0.0265 ms`** (`norm = 0.0265 ms < 2.5 ms`) — **`2.32x`** faster
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest`)
- `pnpm --filter @arcward/web build` — PASS (`1,525` modules, `954 ms`)

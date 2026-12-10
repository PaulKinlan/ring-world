# 2026-12-09 — `perf-wasm-worldgen-oneill-generators-kernel`

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/perf-wasm-worldgen-oneill-generators-kernel` (from `origin/main` `660b058f`)
- **Closes:** `#2562`
- **Refs:** `#736`
- **Owns:**
  - `packages/worldgen/src/generators/wasm/{oneill-kernel.wat,oneill-kernel.wasm,build.ts,bytes.ts,runtime.ts,wasm.test.ts}`
  - `packages/worldgen/src/generators/oneill-habitat-v1.ts`
  - `packages/worldgen/src/generators/oneill-banded-v1.ts`
  - `packages/worldgen/src/generators/oneill-banded-v1.test.ts`
  - `docs/log/2026-12-09-perf-wasm-worldgen-oneill-generators-kernel.md`

## Problem

Both closed-cylinder generators blew past `BUDGETS.tileGenMs = 4 ms` on L0 tiles because they evaluated pure-TS `fbm2`/`ridged2` per-cell (`4,489` times per tile) and repeated trig/row terms per cell:

- `oneill-habitat-v1` ran `~12.77 ms` locally (`56.5–60.5 ms > 40 ms` Rule-9 CI flake in `generators.test.ts:124`).
- `oneill-banded-v1` ran `~13.28 ms` locally (`41.7 ms` in CI, causing `#2487` to weaken `oneill-banded-v1.test.ts:177` to `150 ms`).

## Implementation

1. **Zero-import WAT/WASM kernel (`packages/worldgen/src/generators/wasm/oneill-kernel.wat`, `3,387 B <= 4,096 B`):**
   - `WebAssembly.Module.imports(mod).length === 0` (`3` pages = `196,608 B` linear memory), built via `src/generators/wasm/build.ts` (`wat2wasm`) into `oneill-kernel.wasm` and `bytes.ts`.
   - Separable per-octave noise loops (`$accumMacro`, `$accumLocalDual`): column wrap/floor/quintic-`u`/`hashLane` execute `67x` per octave instead of `4,489x`; row floor/quintic-`v` execute `67x` per octave; register-cached cell gradients skip `hashY` and `GX`/`GY` loads across contiguous same-cell column spans.
   - Fused dual-field local octave pass (`$accumLocalDual`) evaluates both `fbm2` (`hills`) and `ridged2` (`ridges`) together per octave, sharing coordinate setup, row math, and gradient-cell cache checks.
   - Window-column mask (`COL_WIN`) skips macro and local noise octaves completely on glazing columns.
   - Single-pass `evalOneillTile` handles both `oneill-habitat-v1` and `oneill-banded-v1`, writing `Float32Array` heights (`f32.demote_f64`), `f64` `minH`/`maxH`, and `65x65` `Uint8Array` materials with exact priority ordering (`bandedMatOrder`).
2. **Synchronous runtime & `atob`-free decode (`packages/worldgen/src/generators/wasm/runtime.ts`):**
   - `decodeOneillWasmBase64` uses a pure-JS `B64_LUT` lookup table (`atob`-free).
   - Lazy `WebAssembly.Module` + `WebAssembly.Instance(mod, {})` initialization with automatic pure-TS fallback when `WebAssembly === undefined` or dynamic compilation is disallowed.
3. **Generator integration & row/col hoisting:**
   - Updated `oneill-habitat-v1.ts` (`habitatGenerateTile`) and `oneill-banded-v1.ts` (`bandedGenerateTile`) to populate hoisted column/row buffers directly in WASM memory, and hoisted per-row/per-column trig/meander/cap-lift/terrace/shoulder/window terms in the pure-TS fallback of `oneill-banded-v1.ts`.
   - Restored `oneill-banded-v1.test.ts` lines 167–177 back to the canonical `BUDGETS.tileGenMs = 4 ms` / `expect(m.normalisedMs).toBeLessThan(40)` (`10x` Rule-9 CI cap).

## Measurements & Parity

- **Bit-exact differential parity (`src/generators/wasm/wasm.test.ts`):**
  - `Uint32Array` bitwise equality on all `67x67` `Float32Array` heights, `Object.is` equality on `minH`/`maxH`, and exact `65x65` `Uint8Array` material equality vs pure TS across `oneill-habitat-v1` (`islandThree`, `rama`, `oceanFraction` `0` / `0.95`) and `oneill-banded-v1` (`islandThreeBanded`, `bands` `4`/`3`/`6`, land/window/shoulder/cap/seam tiles) at levels `0, 1, 2, 4, 8, 12`.
  - Pure-TS fallback verified under `WebAssembly === undefined`.
- **L0 tile budget & WASM speedup (`@arcward/perfkit` `measureBudget`, Node on M-series Mac):**
  - `oneill-habitat-v1 L0` (`wasm.test.ts`): `12.959 ms` (TS) -> **`0.331 ms` (`norm=0.331 ms`, `39.1x` speedup, `12.1x` below `4 ms` budget)**.
  - `oneill-banded-v1 L0` (`wasm.test.ts`): `13.266 ms` (TS) -> **`0.300 ms` (`norm=0.256 ms`, `44.3x` speedup, `15.6x` below `4 ms` budget)**.
  - `generators.test.ts`: `oneill-habitat-v1 L0 tile: 0.37 ms` (was `12.77 ms`).
  - `oneill-banded-v1.test.ts`: `oneill-banded-v1 L0 tile: 0.34 ms` (was `13.28 ms`).

## Verification

- All checks run after the final edit: `node src/generators/wasm/build.ts --check`, `biome check`, `@arcward/worldgen` `tsc --noEmit`, `vitest run --project node src/generators/`, `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web run build`.

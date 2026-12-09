# `starship-docks/wasm` Kernel Acceleration (`docks-kernel`, `#736`)

- **Agent:** `[antigravity hydrogen-l-tf-high]` (`ui-craft`)
- **Date:** 2026-12-09
- **Refs:** `#736`, `#2827`
- **Branch:** `antigravity/perf-wasm-render-starship-docks-kernel`

## What changed

- Added `packages/render/src/starship-docks/wasm/`:
  - `docks-kernel.wat` & compiled `docks-kernel.wasm` (**`2,189 B <= 4,096 B`**, `0` WASM imports, static `1`-page `65,536 B` linear memory, `0` `memory.grow`):
    - `prepareCandidates`: `760 m` cell scan with exact `i64` Great Ringworld wrap (`1.24e9`), PRNG salts `23..79`, O'Neill Option B `±(radiusM + 14 m)` window exclusion, exact `deltaAlong` wrap, distance & frustum cone culling.
    - `tryPackDock`: 4-cardinal slope/relief (`<= 0.55 * radiusM`) and ocean exclusion (`h < -0.5`), deck height seating, `distFade`, `approachFactor`, `yawRad`/`padPhase`/`themeHash` (`97..137`), `funnelScale`, and `16`-float GPU instance packing.
  - `build.ts` & generated `bytes.ts` (self-contained `resolveWat2Wasm()` + `--check`).
  - `runtime.ts` (lazy synchronous init, pure-JS `B64_LUT` `atob`-free decode, `DOCK_THEMES` initialization, exact `groundSampler` call sequence, and automatic pure-TS fallback).
  - `wasm.test.ts` (`.wasm`/`1`-page/`0`-import/`build.ts --check`, `WebAssembly` undefined & CSP compile-throw fallback, `0` Float32 bit diffs via `Uint32Array` & exact `groundSampler` call parity across Open Ringworld, Great Ringworld `942,477,796,076 m`, O'Neill Option A & Option B `bands: 6 & 3`, wrap seams, `NaN`/`±Infinity`/`-0`, and `@arcward/perfkit` `measureBudget`).
- Minimal wiring in `packages/render/src/starship-docks/placement.ts` (`0` edits to `pass.ts`, `*.wgsl`, `index.ts`, `public.ts`, `packages/core`).

## Measurements & Verification

- **Binary budget:** `docks-kernel.wasm` = **`2,189 B`** (`<= 4,096 B`), `0` WASM imports, static `1` page (`65,536 B`).
- **CPU budget (`@arcward/perfkit` `measureBudget`, `factor = 1.00`):**
  - `wasm.test.ts` pack budget: **`0.0340 ms`** (`< 5.0 ms` Rule-9 `10x` CI cap).
  - `pass.test.ts` pack budget: **`0.0203 ms`** (`< 5.0 ms` Rule-9 `10x` CI cap).
- **Checks run on final commit:** `build.ts --check`, `biome check`, `@arcward/render tsc --noEmit`, `vitest --project node src/starship-docks/`, `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web run build`.

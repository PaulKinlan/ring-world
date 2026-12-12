# 2026-12-12 — Perf #5281: Closed-cylinder generateOverview WAT/WASM kernel (0-ULP, 0 imports)

**Issue:** #5281 (`PR #5282`)  
**Author:** Antigravity Gemini (`render-sky`)  
**Base:** `origin/main` (`5114f4ef3`)  
**Scope:**
- `packages/worldgen/src/generators/overview-wasm/{cylinder-overview-kernel.wat,cylinder-overview-kernel.wasm,bytes.ts,build.ts,runtime.ts,wasm.test.ts}`
- `packages/worldgen/src/generators/cylinder-generator.ts` (wires `oneill-habitat-v1` and `topopolis-v1`)
- `packages/worldgen/src/generators/oneill-banded-v1.ts` (wires `oneill-banded-v1`)
- `docs/log/2026-12-12-perf-5281-cylinder-overview-wasm.md`
- (`0` changes to `packages/core`, `telescope/**`, or `season-look/**`)

## Profile & Budgets (`@arcward/perfkit` `measureBudget`, `4096x64` full cylinder overview)

| Generator | Pure TS (ms) | WASM (ms) | Normalised (ms) | Factor | Speedup | Parity |
| --- | --- | --- | --- | --- | --- | --- |
| `oneill-habitat-v1` | `351.68` | `6.47` | `6.21` | `1.05` | **`54.3x`** | `0-ULP` bit-exact (`Uint32Array` `heights` + `Uint8Array` `albedo`) |
| `oneill-banded-v1` | `203.48` | `3.72` | `3.72` | `1.00` | **`54.7x`** | `0-ULP` bit-exact (`Uint32Array` `heights` + `Uint8Array` `albedo`) |
| `topopolis-v1` | `404.96` | `9.31` | `9.31` | `1.00` | **`43.5x`** | `0-ULP` bit-exact (`Uint32Array` `heights` + `Uint8Array` `albedo`) |

Earlier standalone Vite SSR baseline (`a9c758dad`, unnormalised 2-round mean, for reference alongside `ring-v1` WASM `8.45 ms`):
- `oneill-habitat-v1` (`4096x64`): `346.82 ms`
- `oneill-banded-v1` (`4096x64`): `200.99 ms`
- `topopolis-v1` (`4096x64`): `364.10 ms`

## Kernel Architecture & Budgets

- **Binary:** `cylinder-overview-kernel.wat` compiled via `build.ts` to **`3,874 B`** (`<= 4,096 B` sync decode budget in `tools/check/src/wasm-budget.ts`), **`0` WASM imports**, decoded without `atob`, byte-identical to embedded `bytes.ts`.
- **Memory layout:** 7 WASM pages (`448 KiB`) processing strip blocks (`cw <= 512`, `rh <= 64`, `cw * rh <= 8,192`) so row band parameters, column `u`/`s`/band/window metadata, and per-octave X lattice prep are hoisted out of the inner `(x, y)` texel loop.
- **Exact parity & fallback:**
  - `mode = 0` (`oneill-habitat-v1`), `mode = 1` (`oneill-banded-v1`), `mode = 2` (`topopolis-v1`).
  - Window columns (`COL_WIN[x] === 1`) in `oneill-banded-v1` bypass macro + local noise completely and emit exact packed RGBA8 mullion/glazing texels.
  - Pure-TS fallback runs transparently whenever `WebAssembly` is unavailable, instantiation fails, `width <= 0 || height <= 0`, row bands are empty, or octave parameters differ from `{ lacunarity: 2, firstPeriodY: 0, count <= 16 }`.

## Verification Record

- `node packages/worldgen/src/generators/overview-wasm/build.ts --check`: **PASS** (`3874 B <= 4096 B, 0 imports`)
- `pnpm --filter @arcward/worldgen run lint`: **PASS** (`biome check .`, `587` files, `0` errors)
- `pnpm --filter @arcward/worldgen run typecheck`: **PASS** (`tsc --noEmit -p tsconfig.json`)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/overview-wasm/wasm.test.ts`: **PASS** (`4/4` tests)
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: **PASS** (`149 passed | 1 skipped (150)` files, `832 passed | 1 skipped (833)` tests; pre-existing env-gated skip in `src/overview/picture.test.ts`)
- Full off-GPU strict check (`TURBO_FORCE=true pnpm check --strict --browser=none`) run on final commit and recorded in `PR #5282`.

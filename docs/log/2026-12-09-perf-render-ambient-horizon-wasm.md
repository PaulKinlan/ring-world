# 2026-12-09 — `663 B` zero-import WAT/WASM kernel for `bakeHorizonOcclusionCpu` (`#736`)

- **Tool & model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/perf-render-ambient-horizon-wasm` (from `origin/main` at `0c7ce8eb`)
- **Ref:** `Refs #736`
- **Pivot rationale:** `packages/render/src/vegetation-look/` exports single-sample CPU mirrors (`foliage.ts`, `wind.ts`) with no batch CPU loop (real work runs in WGSL), `caves-lighting/` packs `<= 12` slots, and `world-markings/` + `inscriptions/` already have WASM kernels. `packages/render/src/ambient/horizon.ts` (`bakeHorizonOcclusionCpu`) runs an `outW * outH * 8 * steps` nested horizon march in pure TypeScript (`~251k` iterations per `67x67` tile, `~917k` per `130x130` tile) with `0` open PR overlaps.
- **Conflict guard:** Zero edits to `*.browser.test.ts`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`.

## Changes made

1. **Zero-import WAT/WASM module (`packages/render/src/ambient/wasm/`):**
   - `horizon-kernel.wat` -> `horizon-kernel.wasm` (**`663 bytes <= 4,096 B`**, `0` imports, exports `mem` (`2..4096` pages) and `bakeHorizon`). Uses branchless `select` coordinate clamping, `f64.sub(h, h) == 0.0` finiteness checks matching TS `Number.isFinite` semantics (`NaN`/`±Infinity` -> `0` for `h0`, `h0` for sample `hs`), `hs > h0` division skipping + `f64.max`, `maxSlope >= 1e8` clamp, and `i32.trunc_sat_f64_s` `Uint8Array` / `f32` output stores.
   - `build.ts` (`--check`) + `bytes.ts` (`HORIZON_KERNEL_WASM_B64`).
   - `wasm/index.ts`: pure-JS `B64_LUT` decoder (`atob`-free), `WebAssembly === undefined` / throwing `WebAssembly.Module` fallback, `refreshViews()` dynamic memory growth up to 256 MiB, cached `(dx, dy, rDist)` tables across same-dimension tiles, and zero per-call heap allocations when `out` is supplied.
2. **Horizon CPU bridge & defensive guards (`packages/render/src/ambient/horizon.ts`):**
   - Preserved `bakeHorizonOcclusionCpuTs` for fallback/parity and routed `bakeHorizonOcclusionCpu` through `bakeHorizonOcclusionWasm`.
   - Guarded missing/non-ArrayLike `heights` in `sampleHorizonOcclusionAt` and missing `encoder`/`heightView`/`outAoView` in `HorizonOcclusionBaker.encode`.
3. **Tests (`packages/render/src/ambient/wasm/horizon.test.ts`):**
   - Verifies `663 B <= 4,096 B` zero-import binary, `.wasm === bytes.ts` exact parity + conditional `build.ts --check`, `atob = undefined` decoding, `WebAssembly = undefined` & throwing `Module` fallback, bit-exact `Buffer.compare === 0` parity on `Float32Array` & `Uint8Array` (`67x67 -> 65x65` border=1, rugged bowls/ridges, `1e308 / -1e308`, `NaN / ±Infinity`, nullish `heights`), and constant Rule-9 `10x` `measureBudget` (`0` raw `performance.now()`).

## Speedup & verification

- `128x128` `Uint8Array` bake (`130x130` border=1 heightfield via `measureBudget`): WASM **`2.461 ms`** vs TS `5.302 ms` (**`2.15x` faster**, `norm=2.213 ms` << `50 ms` Rule-9 10x limit, `Buffer.compare === 0`).
- Post-final-edit checks: `build.ts --check` (`663 bytes`), `biome check` (`14` files), `@arcward/render tsc --noEmit`, `node tools/check/src/cli.ts`, `src/ambient/*` Node Vitest (`4/4` files, `26/26` tests), `@arcward/render` Node Vitest (`150/151` files / `975/976` tests — 1 pre-existing failure in untouched `src/groundcover/pass.test.ts:455`), `turbo run typecheck lint --affected` (`46/46` tasks), and `@arcward/web run build` (`2.15s`).

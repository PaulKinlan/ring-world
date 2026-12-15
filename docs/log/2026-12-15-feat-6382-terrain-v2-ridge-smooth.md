# 2026-12-15 — Soften sharp terrain-v2 ridge crests via grid-only crest smoothing (`#6382`)

- **Tool:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/feat-6382-terrain-v2-ridge-smooth`
- **Issue:** `Closes #6382`
- **PR:** `#6388`

## Design & Decision

Initially tested mutating `SMOOTH_RIDGE_K` and `evalV2OctaveEnvelope` alongside `V2_CREST_RATE`, which changed pointwise `terrainVersion=2` `heightAt` and broke `packages/address/src/golden/links-1-dev.json` (`tool-gen-release`) and the `#6354` `amber-hollow` Hero Portal landing (`apps/web/src/first-light/first-light.test.ts`), as well as shifting `carve.test.ts` outflow.
Per `@coordinator` direction (Option A), reverted `SMOOTH_RIDGE_K` (`0.14`) and `evalV2OctaveEnvelope` (`[0.25, 1.15]`) so pointwise `v2` `heightAt`, `links-1-dev.json`, `first-light.test.ts`, and `carve.test.ts` stay `100%` untouched, and applied grid-only `V2_CREST_RATE` (`0.12` -> `0.18`) across the 2-pass `f32x4` `v128` SIMD `$talusPass` / TS reference (`0.000 ms` GPU cost).

## Changes

1. **`packages/worldgen/src/terrain/v2.ts`** & **`packages/worldgen/src/terrain/wasm/terrain-v2-kernel.wat`** (+ rebuilt **`wasm/bytes.ts`**, **`wasm/terrain-v2-kernel.wasm`**):
   - Bumped `V2_CREST_RATE` from `0.12` -> `0.18` in `v2.ts` and `$talusPass` (`(f32.const 0.18)`) in `terrain-v2-kernel.wat`.
   - Kept `SMOOTH_RIDGE_K = 0.14`, `evalV2OctaveEnvelope` (`0.25 + 0.9 * smooth01(t)`), `terrainVersion !== 2` (`v1`) terrain, pointwise `v2` `heightAt`, `golden/1-dev/terrain.json`, `links-1-dev.json`, and `carve.test.ts` `100%` untouched.
2. **`packages/worldgen/src/terrain/v2.test.ts`**:
   - Added explicit `expect(V2_CREST_RATE).toBe(0.18)` coverage while keeping `SMOOTH_RIDGE_K` and `evalV2OctaveEnvelope` (`[0.25, 1.15]`) assertions intact.

## Verification

- `node packages/worldgen/src/terrain/wasm/build.ts --check`: `terrain-v2-kernel.wasm` `4096 bytes (<= 4096)` (exact match with `.wat` and `bytes.ts`).
- `pnpm --filter @arcward/worldgen exec vitest run src/terrain/v2.test.ts src/terrain/seam.test.ts src/terrain/golden.test.ts src/water/carve/carve.test.ts`: `4/4` files (`29/29` tests) passed (`0-ULP` WASM vs TS parity across all presets/levels, `0.0` seam parity, `delta norm = 0.0540 ms <= 0.15 ms` budget).
- Stage 1 off-GPU `pnpm check --strict --browser=none` run on final commit (see PR `#6388` comment).

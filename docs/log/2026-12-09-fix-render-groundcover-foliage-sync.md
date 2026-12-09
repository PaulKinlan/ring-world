# Session Log: GroundCover CPU/WASM Audit & Sync `@gc-foliage` with `#2136` `foliage.wgsl` (`Refs #736`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`render-post`)
- **Date:** 2026-12-09
- **Issues:** `Refs #736`
- **Branch:** `antigravity/fix-render-groundcover-foliage-sync`

## 1. `packages/render/src/groundcover/` CPU -> WAT/WASM Audit

Audited every CPU builder and loop inside `packages/render/src/groundcover/` (warm Node v25.3.0 timings):

- **Scatter / Culling:** Runs 100% on GPU via `scatter.wgsl` (`csScatter`). CPU only builds a 5x5 tile-layer lookup (`fillTileWindowUniforms` in `terrain-source.ts`: `<= 25` slots * `<= 5` levels, callback-bound on `source.lookupSlot`) and O(1) framing (`computeGridFrameInto` in `cell.ts`: **`0.343 us`/call**).
- **Blade & Rock Meshes (`mesh.ts`):** `buildClumpMesh() + buildRockMesh()` runs once at `init()` (`50` blade vertices + `54` rock vertices = **`10.14 us`** total one-shot startup).
- **Species / Wind Uniforms:** `packSpeciesUniforms` (`<= 8` species on config), `computeWindPhasesInto` (`3` terms), `evalCellSample` (`0.545 us`/call, unit-test mirror only).
- **Verdict:** Zero pure numeric CPU loop in `groundcover/` clears `>= 1.8x` WASM speedup; adding a `WebAssembly.Module` instantiation would cost more than the entire mesh initialization.

## 2. Caught & Fixed `origin/main` Regression in `groundcover/pass.test.ts` (`#2136` Drift)

Running `packages/render/src/groundcover/` on `origin/main` exposed an active failure in `pass.test.ts:455` (`specialises shadeFoliage for blades in the lit shader, in step with foliage.wgsl (#736)`): PR `#2136` (`89cf5d09`) optimized `packages/render/src/vegetation-look/foliage.wgsl` (`* (1.0 / 1.48)`, `vNegDotB > 0.0` gated `inverseSqrt`, `sqrt(vDotBack) * 0.22` factored, `max(0.40 - ndotl, 0.0)`, scalar `sheen`, `(vis * (2.2 * FOLIAGE_INV_PI))`), breaking `pass.test.ts`'s literal substring parity checks against `shadeFoliage`.

- **`packages/render/src/groundcover/pass.ts`:** Synced the `@gc-foliage` specialization block (`fWrap * (1.0 / 1.48)`, `vNegDotB > 0.0` gate before `inverseSqrt`, factored `vDotBack * (... + sqrt(vDotBack) * 0.22)`, `0.40 - fNdotL`).
- **`packages/render/src/groundcover/pass.test.ts`:** Synced the expected `fn shadeFoliage(` strings with `#2136`'s `foliage.wgsl`.

## Verification

- `pnpm exec biome check packages/render/src/groundcover/pass.ts packages/render/src/groundcover/pass.test.ts`: PASS (`2` files, `0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`150 passed (150)` files, `981 passed (981)` tests, `9.05s`).
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS (`790ms`).

# Session Log: Atmosphere CPU LUT Zero-Import WAT/WASM Kernel (#736)

- **Date:** 2026-12-09
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`light`)
- **Branch:** `antigravity/perf-render-atmosphere-lut-wasm` (`Refs #736`)
- **Scope:** `packages/render/src/atmosphere/{lut.ts,wasm/}` (`lut-kernel.wat`, `lut-kernel.wasm`, `build.ts`, `bytes.ts`, `index.ts`, `lut.test.ts`); `0` edits to `pass.browser.test.ts`, `packages/render/src/index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`.

## Audit & Pivot Rationale

Per `#5525`, audited candidate targets with `0` open PRs first:
1. `packages/worldgen/src/models/sites.ts`: `modelSitesFor` runs at `0.0127 ms`/tile (`packages/worldgen/src/terrain/wasm-scalar.test.ts:252`), dominated by external callbacks `provinceBlendAt` (`context/ring-context.ts`) and `groundAndWaterAt` (`5` terrain/water queries per site, already scalar-WASM backed), yielding `< 1.3x` standalone WASM gain.
2. `packages/render/src/ecology/`: zero inner loops (`computeEcologyBlendInto`, `computeEcologyCameraWrapInto`, `packEcologyUniformsInto` — `32` scalar floats).
3. `packages/worldgen/src/lore/`: `wasm/glyphs-kernel.wat` already exists (`inscriptions.ts` evaluates in `< 5 us`).
4. **`packages/render/src/atmosphere/lut.ts` (`buildAtmosLutsCpu`):** `0` open PRs, `16,384` (`256x64`) texels calling `evalNearAtmosphere` `3` times per texel (`49,152` calls + `98,304` transient `{ transmittance, inScatter }` heap allocations, `5.0034 ms` cold / `1.6615 ms` hot TS).

## Implementation

1. **`packages/render/src/atmosphere/wasm/lut-kernel.wat` -> `lut-kernel.wasm` (`1,572 B <= 4,096 B`, zero imports):**
   - Exports `mem` (`12` pages = `786,432 B`, storing `transmittance`, `dayScatter`, and `warmDelta` `256x64` RGBA `Float32Array` tables) and `buildAtmosLuts`.
   - Outer loop along airmass column `x` evaluates `$exp_neg` (`i64.trunc_sat_f64_s` guarded at `< -105.0`, `< 2e-11` rel error) only `4 * width` (`1,024`) times instead of `131,072` calls across `y`, handles `t <= 0` (vacuum / zero optical depth) cleanly, and writes all `3` RGBA `Float32Array` textures with zero per-texel heap allocations.
2. **`packages/render/src/atmosphere/wasm/{build.ts,bytes.ts,index.ts}` & `lut.ts`:**
   - Added `build.ts` (`--check`) + `bytes.ts` (`ATMOS_LUT_KERNEL_WASM_B64`), `B64_LUT` (`atob`-free) decoder, and `typeof WebAssembly !== 'object'` / `Module`-throw TS fallback in `wasm/index.ts`.
   - Wired `buildAtmosLutsCpu` -> `tryBuildAtmosLutsWasm` while exporting `buildAtmosLutsCpuTs` for parity and fallback.
3. **`packages/render/src/atmosphere/wasm/lut.test.ts`:**
   - Verifies `<= 4,096 B` zero-import binary, `.wasm === bytes.ts`, conditional `build.ts --check`, `atob = undefined`, `WebAssembly = undefined` and `Module` error fallbacks, parity (`<= 1e-6`) across `great`/`orbital`/`tuned`/`small`, `starColorOverride`, vacuum, extreme optical depth (`density: 100, haze: 100`), non-finite/negative `tintRGB`/`starColor`, invalid grid dimensions, and constant Rule-9 `10x` `measureBudget` (`< 10.0 ms`, `0` raw `performance.now()`).

## Measured Speedup (Node v25.3.0)

- `buildAtmosLutsCpu(256x64)`: `1.6615 ms` (hot TS) -> `0.3435 ms` (WASM) = **`4.84x` faster** (`5.0034 ms` cold TS -> `0.3435 ms`; `atmosphere/lut.test.ts` `12/12` Vitest wall time dropped `295 ms -> 22 ms`).

## Verification (Post-Final-Edit)

- `node packages/render/src/atmosphere/wasm/build.ts --check`: `lut-kernel.wasm` (`1,572 B <= 4,096`), PASS
- `pnpm exec biome check packages/render/src/atmosphere`: `11` files checked, `0` errors
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node`: `151/151` files, `973/973` tests PASS (`7.16s`)
- `pnpm exec turbo run typecheck lint --affected`: `44/44` PASS
- `pnpm --filter @arcward/web run build`: PASS (`849ms`)

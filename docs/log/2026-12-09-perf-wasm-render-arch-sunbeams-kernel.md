# Session log: WASM kernel for `packages/render/src/arch-sunbeams/sunbeams.ts`

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity gemini-pro-next]`
- **Branch:** `antigravity/perf-wasm-render-arch-sunbeams-kernel`
- **Issue:** `Refs #736` (swarm task `#7372`)

## What was done

1. Authored hand-written zero-import WebAssembly text kernel in
   `packages/render/src/arch-sunbeams/wasm/sunbeams-kernel.wat` (`sunbeams-kernel.wasm` = **2,431 bytes**
   `<= 4,096 B`, fixed static 2-page linear memory `131,072 B`, `0` WASM imports, `0` `memory.grow`):
   - `pack_sunbeams_chunk`: tile-first ring wrap `$delta_pos_s` with bit-exact IEEE-754 `$fmod_pos`,
     cancellation-free inner-cylinder placement (`$sinc_safe` with `1e-2` Taylor threshold +
     4-stage Cody-Waite `$sin_cw`), overflow/underflow-safe `$hypot3` distance culling (`<= 8500 m`),
     `-0`-normalizing `$clean_finite`/`$clamp`, golden-ratio phase fallback preserving original
     candidate index, and 8-float32-per-shaft storage packing into `mem[64..575]`.
   - `pack_sunbeams_uniforms`: clamps and normalizes `sunDirLocal` (`sz >= 0.12`, fallback
     `(0.2, 0.08, 0.976)`), clamps `star.colorRGB` (`NaN -> 1`), applies `reducedMotion` / WCAG
     `0.25 Hz` drift ceiling, and writes 12-float32 header into `mem[0..47]`.
2. Added `packages/render/src/arch-sunbeams/wasm/build.ts` (`wat2wasm` compilation,
   `WebAssembly.validate`, `0`-import and `<= 4,096 B` enforcement, `bytes.ts` codegen + `--check`).
3. Added `packages/render/src/arch-sunbeams/wasm/runtime.ts` with pure-JS `atob`-free `B64_LUT`
   base64 decode, lazy synchronous instantiation, cached static TypedArray views, automatic pure-TS
   fallback when `WebAssembly === undefined` or instantiation fails, and test disable/reset hooks.
4. Minimally wired `packages/render/src/arch-sunbeams/sunbeams.ts` (`packSunbeamShaftsInto`),
   preserving `packSunbeamShaftsIntoTs` as pure-TS fallback/oracle and exposing zero-object
   `packSunbeamShaftsSoAInto` for flat `Float64Array` candidate streams.
5. Added differential parity, fallback, multi-chunk (`> 1,024` shafts), and `@arcward/perfkit`
   `measureBudget` tests in `packages/render/src/arch-sunbeams/wasm/wasm.test.ts` (Rule-9
   constant `10x` `normalisedMs` caps, `0` relative speedup assertions, `0` raw `performance.now()`).

## Measurements & Verification

- **WASM binary:** `sunbeams-kernel.wasm` = `2,431 bytes` (`<= 4,096`), `0` WASM imports, static `2` pages (`131,072 bytes`).
- **`node packages/render/src/arch-sunbeams/wasm/build.ts --check`:** PASS.
- **`pnpm exec biome check packages/render/src/arch-sunbeams/sunbeams.ts packages/render/src/arch-sunbeams/wasm/`:** PASS.
- **`pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`:** PASS.
- **`pnpm --filter @arcward/render exec vitest run --project node src/arch-sunbeams/`:** PASS (`2/2` test files, `8/8` tests passed; bit-exact `Object.is` across all `presets` & `cylinderPresets`, seam wraps, null/invalid skipped candidates, decoupled `circM / (2 * radiusM) > 1e6` fallback, `-0`, `NaN`/`±Infinity`, and `1,120`-shaft multi-chunk pools).
- **`@arcward/perfkit` `measureBudget` (`src/arch-sunbeams/wasm/wasm.test.ts`):**
  - `packSunbeamShaftsInto` (`40 x 512` object array): WASM `0.745ms` (`normalisedMs=0.745ms`) vs TS `0.849ms` (**1.14x speedup**, `< 3ms * 10`).
  - `packSunbeamShaftsSoAInto` (`40 x 512` flat SoA): WASM `0.254ms` (`normalisedMs=0.254ms`) vs TS `0.933ms` (**3.67x speedup**, `< 3ms * 10`).
- **`node tools/check/src/cli.ts`:** PASS (all 15 repo checks).
- **`pnpm --filter @arcward/web run build`:** PASS (`vite build`, `1,480` modules).

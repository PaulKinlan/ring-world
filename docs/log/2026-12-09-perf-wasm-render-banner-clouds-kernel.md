# 2026-12-09 — WAT/WASM cell cache & instance packing kernel for `banner-clouds`

- **Agent:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Task / Refs:** `#9344` Step 3 (`Refs #736, #2219, #3111`)
- **Branch:** `antigravity/perf-wasm-render-banner-clouds-kernel`

## What changed

- Added a zero-import, `<= 4,096 B` standalone WAT/WASM summit cell cache, window-strip exclusion, and instance packing kernel under `packages/render/src/banner-clouds/wasm/`:
  - `banner-clouds-kernel.wat` & compiled `banner-clouds-kernel.wasm` (`2,690 B <= 4,096 B`, static `(memory (export "mem") 1 1)`, `0` WASM imports, `0` `memory.grow` ops).
  - Exports `clearCache()`, `beginScan()`, and `commitBatch(count)` with a 4,096-bucket indirect open-addressed `(wrappedI, cj)` cache table (`2,048` entries, `368` dense `f64` summit records), exact `hashCell01` bit-mixing, O'Neill Option B `$isBannerInWindow`, mixed hit/miss concentric order preservation, and `48`-miss batching (`canBatch` guard falls back to sequential `1`-item stepping on self-wrapping rings `circCells <= gridRadius * 2 + 1`).
  - `build.ts` & generated `bytes.ts` (`RENDER_BANNER_CLOUDS_KERNEL_WASM_B64`) with `--check` verification.
  - `runtime.ts` implementing lazy synchronous module compilation, pure-JS `Int16Array(128)` `B64_LUT` decoding (`0` `atob`/`Buffer` references), static 1-page TypedArray views, and transparent pure-TS `ArrayBuffer(65_536)` fallback (`WebAssembly === undefined` or throwing `WebAssembly.Module`).
  - `wasm.test.ts` testing binary size/imports/memory/base64 invariants, `--check`, missing/throwing `WebAssembly` fallbacks, `0`-ULP `Float32Array`/`Uint32Array` & `Object.is` parity across cold/warm/mixed-pan frames, Option B `bands = 6`/`3`, seam wraps, `tiny self-wrapping ring (circCells = 5)`, synthetic terrain, custom options/`>1024`-pair TS fallback, `NaN`/`Infinity` probes, skip reasons, dual `BannerCloudsCellCache` isolation, mid-stream `TS <-> WASM` toggles, and Rule-9 CPU budgets.
- Hooked the runtime into `BannerCloudsCellCache` and `packBannerCloudsInto` in `packages/render/src/banner-clouds/placement.ts` (keeping `pass.ts`, `*.wgsl`, `index.ts`, and `packages/core` untouched).

## Verification & Measurements

- `node packages/render/src/banner-clouds/wasm/build.ts --check`: PASS (`2690 B <= 4096 B`)
- `pnpm exec biome check --write packages/render/src/banner-clouds/placement.ts packages/render/src/banner-clouds/wasm/*.ts`: PASS (`0` fixes needed)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/banner-clouds/`: PASS (`2/2` files, `12/12` tests)
  - `@arcward/perfkit measureBudget` (`warmN = 200` warm cache-hit loop, `coldN = 20` cold loop):
    - Single-module run: `warm=1.36 us (norm=0.00136 ms)` vs TS `4.56 us` (**`3.36x`**, real warm budget `< 0.05 ms`, Rule-9 CI 10x cap `0.5 ms`); `cold=6.48 us (norm=0.00648 ms)` vs TS `25.40 us` (**`3.92x`**, real cold budget `< 1.0 ms`, Rule-9 CI 10x cap `10.0 ms`).
    - Full render suite run: `warm=0.23 us (norm=0.00023 ms)` vs TS `3.96 us` (**`16.91x`**); `cold=15.74 us (norm=0.01574 ms)` vs TS `21.23 us` (**`1.35x`**).
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`261/261` files, `1,614/1,614` tests)
- `pnpm --filter @arcward/web run build`: PASS (`1,881` modules, `✓ built in 933ms`)
- `node tools/check/src/cli.ts` & `pnpm --filter @arcward/tool-check test`: `0` errors in changed files; `14` pre-existing errors inherited from `origin/main` (`7e30ef12`) in unrelated files (`packages/render/src/upper-sprites/pass.ts`, `apps/web/src/ringworld-flight/tools-dock.ts`, `apps/web/src/soaring-hud/boot.ts`), failing `checks.test.ts` (`1/27`) and `ui-hygiene.test.ts` (`1/4`) while the remaining `8/10` test files (`66/68` tests) passed.

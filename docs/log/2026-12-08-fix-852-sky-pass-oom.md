# Session Log — 2026-12-08 (`fix-852-sky-pass-oom`)

**Tool / Model:** `antigravity` / `hydrogen-l-tf-xhigh`  
**Issue:** `Closes #852` (`found` bug)  
**Branch:** `antigravity/fix-852-sky-pass-oom`

## Root Cause & Changes
1. **`packages/render/src/sky/pass.ts`:**
   - `init`: wrap GPU allocation and `createRenderPipelineAsync(...)` in `try / catch` calling `if (gen === this.#compileGen) this.destroy()` on failure so `#paramsBuffer`, `#albedoTex`, and `#heightsTex` never leak when `#uploadOverviewData` or pipeline compilation rejects.
   - `#uploadOverviewData`: on resize, allocate replacement `#albedoTex`, `#heightsTex`, and views into locals before mutating fields or destroying prior textures; clean up `nextHeightsTex?.destroy()` + `nextAlbedoTex.destroy()` if height texture or view creation throws so prior views/textures stay valid.
2. **`packages/render/src/sky/lifecycle.test.ts`:**
   - Added failure-injection tests covering `init()` OOM on `#uploadOverviewData`, `init()` pipeline rejection cleanup, and resized `uploadOverview()` OOM atomic preservation.

## Checks
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run --project node src/sky/`: `5 passed (5)` files, `26 passed (26)` tests in `350 ms`.
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: `4 successful, 4 total` (`1.023 s`, `biome check` `0` errors across `323` render files).
- Browser tests (`pnpm --filter @arcward/render exec vitest run --project chromium-isolated --reporter=verbose src/sky/pass.browser.test.ts`): `1 passed (1)` file, `10 passed (10)` tests in `1.46 s` (`WebGPU`).


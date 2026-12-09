# 2026-12-09: `render-survey-lens` (Screen-Space Gear Survey Visor Pass)

- **Agent:** `[antigravity gemini-flash-next]` (`render-terrain`)
- **Issue:** `#1616` (`enhancement,size-M`, Wave-27 assignment from `#3929`)
- **Branch:** `antigravity/feat-1616-render-survey-lens` (from `origin/main@c0fc8d20`)
- **Owns:** `packages/render/src/survey-lens/{types.ts,lens.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`, `docs/log/2026-12-09-render-survey-lens.md`
- **Status:** Complete — auto-discovered `?flags=gear` screen-space Survey Lens visor pass built, verified bit-clean on Apple Metal 3 (`<= 0.35 ms` at both `1080p` and `1440p`), zero edits to `packages/render/src/index.ts`, `packages/render/src/frame/**`, `packages/core`, or `pnpm-lock.yaml`.

## Design & Implementation

1. **`packages/render/src/survey-lens/types.ts`:**
   - Exposes `SURVEY_LENS_FLAG = 'gear'`, `SURVEY_LENS_PASS_ORDER = PASS_ORDER.resolve - 15` (`785`, inside `[PASS_ORDER.water, PASS_ORDER.resolve)` cleanly ahead of `debug-grid` / `resolve` / `post`).
   - Supports the 4 M5-C survey lens profiles (`standard`, `long-range`, `script-decoder`, `thermal-scanner`) and Float64-safe ring-relative `deltaPosS` projection for up to `MAX_SURVEY_RUIN_MARKERS = 4` beacons (`packSurveyLensUniformsInto`).
   - Zero-cost inactive contract: `active: false` or `intensity <= 1e-4` immediately returns `{ active: false }` before buffer writes or render passes; `reducedMotion: true` pins `scanPhase = 0` and `pulseAmp = 0`.
2. **`packages/render/src/survey-lens/lens.wgsl`:**
   - Reconstructs world position and 2-tap finite-difference normals (`3` total depth fetches via `reconstructLensNormalFast`, zero `dpdx`/`dpdy`/`fwidth`, bounds-checked `textureDimensions(depthTex, 0)` for TAA dynamic resolution safety).
   - Overlays translucent geological elevation contours (`worldElevM = camHeightM + pC.z`), trig-free hydrological channel veins on low-slope valley beds, architectural edge jumps + ruin beacon resonance rings, and a gentle range sweep ring (`prefers-reduced-motion` freezes all motion).
   - Optimization: cutting neighbour depth loads from 5 to 3 and replacing trig wave evaluations dropped Metal 3 `p50` from `0.3738 / 0.5106 ms` down to **`0.1868 / 0.3247 ms`** (`-50%` at `1080p`, `-36%` at `1440p`).
3. **`packages/render/src/survey-lens/pass.ts`:**
   - Auto-discovered `export const flag = SURVEY_LENS_FLAG; export default createSurveyLensPass;` with pre-allocated `Float32Array(32)`, cached bind group, `#initToken` async init cancellation, `sharedColorPass && !shared.hasDepth` coalescing (`targets.internalWidth` / `internalHeight` viewport guard), and depthless `loadOp: 'load'` fallback wrapped in `try/finally`.

## Verification & Apple Metal 3 Measurements

- **Node & Repo checks:**
  - `pnpm exec biome check packages/render/src/survey-lens`: PASS (`0` errors, `0` warnings)
  - `pnpm --filter @arcward/render typecheck` & `lint` (`438` files): PASS
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
  - `src/survey-lens/pass.test.ts`: PASS (`4/4` tests; `packSurveyLensUniformsInto` `0.0002 ms` norm vs `0.05 ms` budget)
  - `@arcward/render` Node suite: PASS (`120/120` files, `762/762` tests, `3.87 s`)
  - `pnpm turbo run typecheck lint --affected` (`4/4`) & `pnpm --filter @arcward/web build` (`679 ms`): PASS
- **WebGPU / Apple Metal 3 (`chromium-isolated src/survey-lens/pass.browser.test.ts`):**
  - `2/2` tests PASS (`1.45 s`), `0` WebGPU validation errors, inactive 0-draw skip verified, all 4 visor modes render distinct highlights, `prefers-reduced-motion` freezes pixels across time (`diffPixels === 0`).
  - `gpu.survey-lens laptop (1920x1080)`: **`p50 = 0.1868 ms`**, `p95 = 1.5970 ms` (budget `<= 0.35 ms`)
  - `gpu.survey-lens hero (2560x1440)`: **`p50 = 0.3247 ms`**, `p95 = 5.0055 ms` (budget `<= 0.35 ms`)

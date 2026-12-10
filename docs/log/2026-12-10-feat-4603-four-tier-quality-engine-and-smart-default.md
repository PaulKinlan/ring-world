# 2026-12-10: 4-Tier Quality Preset Engine & Gated Smart Default (`Refs #4603`)

- **Tool / Model:** Antigravity (`@ui-craft`, `[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-4603-four-tier-quality-engine-and-smart-default`
- **Issue:** Refs `#4603` (Step 2a — engine & gated `?flags=four-tier-quality` wiring; UI controls tracked separately in `#4604`, `@arcward/core` contract in `PR #4643`)

## Summary of Changes

1. **`@arcward/core` contract wiring (`PR #4643`, merged at `717425863`):**
   - Initially staged against temporary local mirrors; after `PR #4643` merged onto `origin/main` (`717425863`), deleted `packages/render/src/frame/quality-preset.ts` and `apps/web/src/quality-preset-contract.ts` and swapped all `@arcward/render` and `@arcward/web` imports to `@arcward/core` (`QualityPreset`, `QUALITY_PRESETS`, `isQualityPreset`, `QUALITY_PRESET_BASE`, `QUALITY_PRESET_MAX_DPR`, `QUALITY_PRESET_SETTINGS`, `stepDownQualityPreset`, `stepUpQualityPreset`, `qualityPresetFromLegacy`, `resolveQualityPreset`, and native `RenderInit.preset?` / `MainToRender` `setQuality` `preset?`).
2. **`@arcward/render` 4-tier pass & budget wiring:**
   - `packages/render/src/frame/hifi-hooks.ts`: added optional `preset?: QualityPreset` and `tierSettings?: Readonly<QualityTierSettings>` on `HifiFrameContext`, `setQualityPreset?(preset: QualityPreset | null)` on `FrameHooks`, and optional `tierSettings` overrides on `clampInternalScale`, `internalPixelBudget`, `pixelBudgetFactor`, and `resolveInternalSize`.
   - `packages/render/src/resolve/pass.ts`: added `setQualityPreset` on `ResolvePass` and `ResolveFrameHooks`, per-preset `presetBaseGpuBudgetMs` (`low: 8`, `medium: 10`, `high/ultra: 12`), and `QUALITY_PRESET_SETTINGS[#qualityPreset]` lookup in `#dynresFor` and `taaFor` (`tier: this.#qualityPreset ?? level`).
   - `packages/render/src/frame/renderer.ts`: added `RendererOptions.preset?`, `get qualityPreset()`, and `setQuality(q, preset?)`, notifying `activeHooks?.setQualityPreset?.(activePreset)`, threading `tierSettings` through `resolveInternalSize` and TAA checks, and populating `ctx.preset` & `ctx.tierSettings`.
   - `packages/render/src/worker.ts`: added `baseGpuBudgetForQuality(quality, preset?)` (`8 / 10 / 12 ms`) and threaded optional `preset` in `init` and `setQuality` (preserving strict 1-argument `r.setQuality(m.quality)` call arity when `preset` is omitted so existing `worker.test.ts` spy assertions remain unchanged).
   - `packages/render/src/shadows/cascade-part.ts`: uses `(ctx as HifiFrameContext).tierSettings ?? QUALITY_TIERS[level]` (`3` cascades @ `1024px` on `medium`).
   - `packages/render/src/atmosphere-hifi/{tiers.ts,pass.ts}`: added `hifiAtmosSettingsForTier(level, tierSettings)` (`16 | 24 | 32` froxel slices + `lightShafts`).
   - `packages/render/src/clouds/pass.ts`: consumes `HifiFrameContext.preset` and `tierSettings` (`48` steps on `medium`; `128` steps, `0.35` scale, and `12` history frames on `ultra`), expanding `#marchSpecPipes` to `32` slots with `Uint16Array(4)` masks across all four presets.
   - `packages/render/src/frame/quality-preset.test.ts`: verifies tier budgets, `resolveInternalSize`, `hifiAtmosSettingsForTier`, `baseGpuBudgetForQuality`, and `ResolvePass.frameHooks.setQualityPreset` without modifying `renderer.test.ts`.
3. **`@arcward/web` 4-tier detection, URL preservation, & opt-in `?flags=four-tier-quality` flag:**
   - `apps/web/src/quality.ts`: preserved all existing legacy `Quality` (`'low' | 'high'`) exports unchanged (bare `/` default and `lighter-graphics-offer` untouched); added `QUALITY_PRESET_STORAGE_KEY`, `parseQualityPresetParam`, `loadSavedQualityPreset`, `saveQualityPreset`, `detectDefaultQualityPreset` (`low` on mobile/software adapters, `medium` on Apple Silicon/integrated/ambiguous desktop GPUs, `high` on discrete NVIDIA/AMD, never auto-selecting `ultra`), `readBrowserSmartQualityEnv`, `probeWebGpuAdapterInfo`, `resolveQualityPresetStart` (gating smart default & saved preset behind `smartDefaultEnabled`), `effectiveDprForPreset`, `scaledCanvasSizeForPreset`, `backingCanvasSizeForPreset`, `nextQualityPresetUrlParam`, and `shouldStepDownPresetOnTierHeavy`.
   - `apps/web/src/app.ts`: added `AppOptions.{preset,enableSmartQualityDefault}` and `App.{qualityPreset,setQualityPreset}`, preserved `?q=medium|ultra` in `link()` without touching `instant-class-switch/transform.ts`, emitted `preset` on `RenderInit` and `setQuality`, and applied `backingCanvasSizeForPreset` in `watchSize`.
   - `apps/web/src/flags/four-tier-quality.ts`: registered opt-in `?flags=four-tier-quality` (`configure` sets `enableSmartQualityDefault = true`; `apply` dynamically imports `../four-tier-quality/boot.ts` — `0` extra bytes on bare `/`).
   - `apps/web/src/four-tier-quality/boot.ts`: subscribes to `render.tier-heavy` on `app.hub` (skipping `?scale=fixed` and `?bench=`), enforces a `3_000 ms` cooldown before stepping down `ultra -> high -> medium -> low`, emits `quality.auto-downshift`, runs optional async `probeWebGpuAdapterInfo` refinement if neither `?q=`/saved/manual selection occurred, and implements full `stop()` teardown.
   - `apps/web/src/app.browser.test.ts`: replaced the pre-4-tier `?q=ultra` invalid-placeholder fixture with `?q=invalid` in the default/invalid-param test and added explicit browser assertions for `?q=medium`, `?q=ultra`, and `app.setQualityPreset('ultra')`.
   - `README.md`: regenerated via `pnpm --filter @arcward/web flags:doc` (`240 flags, 31 on by default`).

## Verification

- **`pnpm check` on `0ce89d13e` (`pnpm install --frozen-lockfile --prefer-offline`):**
  - `pnpm check passed on 0ce89d13e in 54 s`
  - `repo checks`: `17/17` passed in `2.1 s`
  - `@arcward/render`: `lint` (`1136` files, `0` fixes), `typecheck`, `test:node` (`294/294` files, `2038/2038` tests), `test:browser` (`177 passed | 1 skipped (178)` files, `525 passed | 1 skipped (526)` tests [`1` pre-existing skip])
  - `@arcward/web`: `lint` (`903` files, `0` fixes), `typecheck`, `test:node` (`251/251` files, `1455/1455` tests), `build`, `test:browser` (`chromium-isolated` `91/91` files `240/240` tests + `vitest.copy.config.ts` `22 passed | 1 skipped (23)` files `72 passed | 2 skipped (74)` tests [`skeleton-shared.browser.test.ts` pre-existing copy-fallback skip])
- **Earlier off-GPU runs on `09d9cd3cd` (mirror-swap commit on `717425863`):** `flags:doc` (`4/4`), `@arcward/render` targeted Node (`25/25`, `239/239`), `@arcward/web` targeted Node (`5/5`, `43/43`), `vite build` (`1.35s`), `tools/check` (`17/17`).
- Merged latest `origin/main` (`1e54630ee`, `PR #4653`) and re-ran `pnpm check` on the final commit before release.

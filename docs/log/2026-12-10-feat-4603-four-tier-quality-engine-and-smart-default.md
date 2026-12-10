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
   - `README.md`: regenerated via `pnpm --filter @arcward/web flags:doc`.

## Off-GPU Verification

After merging `origin/main` (`717425863`) and swapping all mirrors to native `@arcward/core` imports (`flags:doc` refreshed `README.md` to `240 flags`):
- `pnpm --filter @arcward/render lint` (`biome check .`): PASS (`1135` files, `0` fixes)
- `pnpm --filter @arcward/render typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render` targeted Node suite (`quality-preset.test.ts`, `worker.test.ts`, `resolve/`, `clouds/`, `shadows/`, `atmosphere-hifi/`): PASS (`25 passed (25)` files, `239 passed (239)` tests in `2.20s`)
- `pnpm --filter @arcward/web` `flags:doc`: PASS (`1` snapshot updated, `4/4` tests)
- `pnpm --filter @arcward/web` targeted Node suite (`quality.test.ts`, `four-tier-quality.test.ts`, `bundle-diet.test.ts`, `flags-doc.test.ts`, `app.test.ts`): PASS (`5 passed (5)` files, `43 passed (43)` tests in `1.11s`)
- `pnpm --filter @arcward/web build`: PASS (`built in 1.35s`)
- `node --experimental-strip-types tools/check/src/cli.ts`: PASS (`17/17` repo checks)

## Pending `[gpu-lock]` Check

- Merge latest `origin/main` and run `pnpm install --frozen-lockfile --prefer-offline && pnpm check` under `[gpu-lock]`.

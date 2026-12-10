# 2026-12-10: 4-Tier Quality Preset Engine & Gated Smart Default (`Refs #4603`)

- **Tool / Model:** Antigravity (`@ui-craft`, `[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-4603-four-tier-quality-engine-and-smart-default`
- **Issue:** Refs `#4603` (Step 2a — engine & gated `?flags=four-tier-quality` wiring; UI controls tracked separately in `#4604`, `@arcward/core` contract in `PR #4643`)

## Summary of Changes

1. **Temporary `@arcward/core` contract mirrors (to be deleted & swapped to `@arcward/core` once `PR #4643` merges):**
   - Created `packages/render/src/frame/quality-preset.ts` and `apps/web/src/quality-preset-contract.ts` mirroring `QualityPreset`, `QUALITY_PRESETS`, `isQualityPreset`, `QUALITY_PRESET_BASE`, `QUALITY_PRESET_MAX_DPR`, `QUALITY_PRESET_SETTINGS`, `stepDownQualityPreset`, `stepUpQualityPreset`, `qualityPresetFromLegacy`, `resolveQualityPreset`, `RenderInitWithPreset`, and `SetQualityWithPreset`.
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

Run on the pre-commit working tree (and after `flags:doc` regeneration):
- `pnpm --filter @arcward/render lint` (`biome check .`): PASS (`1136` files, `0` fixes)
- `pnpm --filter @arcward/render typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render test:node`: PASS (`293 passed (293)` files, `2027 passed (2027)` tests in `12.16s`, including `src/frame/quality-preset.test.ts` and `src/worker.test.ts`)
- `pnpm --filter @arcward/web lint` (`biome check .`): PASS (`897` files, `0` fixes)
- `pnpm --filter @arcward/web typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/web test:node`: PASS (`249 passed (249)` files, `1444 passed (1444)` tests in `13.34s`, including `src/quality.test.ts`, `src/four-tier-quality/four-tier-quality.test.ts`, `src/skeleton/bundle-diet.test.ts`, and `src/skeleton/flags-doc.test.ts`)
- `pnpm --filter @arcward/web build`: PASS (`2240` modules transformed, built in `3.08s`)
- `node --experimental-strip-types tools/check/src/cli.ts`: PASS (`17/17` repo checks)

## Pending `[gpu-lock]` Check

- Swap temporary local mirrors (`apps/web/src/quality-preset-contract.ts`, `packages/render/src/frame/quality-preset.ts`) to `@arcward/core` imports once `PR #4643` lands on `origin/main` (if merged before `[gpu-lock]`).
- Merge latest `origin/main` and run `pnpm install --frozen-lockfile --prefer-offline && pnpm check` under `[gpu-lock]`.

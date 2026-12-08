# Session log — User-Facing Quality Tier Toggle & Backing Resolution Readout (`#300`)

- **Date:** 2026-12-08
- **Agent:** `antigravity gemini-pro-next` (`player-controller`)
- **Issue:** Closes `#300`
- **Branch:** `antigravity/feat-300-quality-toggle` (based on `origin/main` `a316a8b`)

## What changed

1. **`apps/web/src/quality.ts`** & **`apps/web/src/quality.test.ts`**:
   - Added `BackingResolution` and `backingCanvasSize(width, height, dpr, quality, maxDim = 8192)` matching `Renderer.resize`'s exact pixel clamping/rounding (`Math.max(1, Math.min(maxDim, Math.round(dim * dpr)))`).
   - Added `nextQualityUrlParam(next, initialUrlParam, defaultQuality = 'high')` so runtime quality switches keep `?q=` when the page opened with an explicit `?q=` or departs from the default tier, and drop redundant `?q=` when returning to the clean default tier.
2. **`apps/web/src/app.ts`** & **`apps/web/src/app.browser.test.ts`**:
   - Tracked live `backingSize: BackingResolution` updated on boot, every `watchSize` resize callback, and `app.setQuality(quality)` (deduplicated so subscribers only fire when dimensions, DPR, or tier actually change).
   - Added `app.onQualityChange(listener)` (cleaned up in `app.stop()`), and switched `keptQuality` in `setQuality` to `nextQualityUrlParam(quality, initialQuality.urlParam, initialQuality.quality)`.
   - Extended `app.browser.test.ts` to verify `backingSize`, `onQualityChange`, and clean URL return on `low -> high`.
3. **`apps/web/src/integration/quality-api.ts`** & **`quality-api.test.ts`** (new) + **`apps/web/src/flags/ui-onboarding-and-privacy.ts`**:
   - Added `qualityUiApi(app)` (mirroring `touchUiApi` / `mobileLayoutUiApi`) wiring `getQualityInfo`, `subscribeQuality`, and `setQuality` into `mountUi(...)`.
4. **`packages/ui/src/types.ts`** & **`packages/ui/src/index.ts`**:
   - Exported `UiQualityInfo` (`{ quality: Quality; width: number; height: number; dpr: number }`) and added optional `getQualityInfo`, `subscribeQuality`, and `setQuality` callbacks to `UiApi` (zero `packages/core` edits).
5. **`packages/ui/src/panels/perf-hud/quality.ts`** & **`quality.test.ts`** (new), **`packages/ui/src/panels/perf-hud/panel.ts`**, **`packages/ui/src/panels/perf-hud/panel.browser.test.ts`**, and **`packages/ui/src/style.ts`**:
   - Added pure `formatBackingResolution(info)` formatting `W×H · <tier>` (e.g., `1920×1080 · high`) or tier-only when dimensions are not yet known.
   - Added a compact `.aw-hud-quality` toolbar directly beneath the `Performance` header when quality callbacks are supplied (omitted otherwise): fixed tabular-nums `[data-role="quality-res"]` badge updated strictly in place via `setText` without allocating DOM nodes, paired with an accessible `High` / `Low` segmented toggle (`role="group"`, `aria-label="Render quality"`, `aria-pressed`) that blurs on click so gameplay hotkeys stay active, switches tiers at runtime without reloading, toasts the new tier, and unsubscribes on `destroy()`.

## Scope & disjointness

- Zero edits to `packages/core/**`, `packages/ui/src/{mount,format}.ts`, `mode/`, `ring-picker/`, `survey-readout/`, `time/`, `touch-controls/`, or `mobile-menu/`.
- Disjoint lines in `packages/ui/src/{types,style}.ts` and `apps/web/src/flags/ui-onboarding-and-privacy.ts` relative to `PR #601` (`#250`) and `PR #595` (`#279`).

## Checks & measurements

- `pnpm exec biome check` (14 code/test files): pass, 0 errors/warnings.
- `pnpm --filter @arcward/ui typecheck`: pass.
- `pnpm --filter @arcward/web typecheck`: pass.
- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/ui exec vitest run --project node`: `7/7` files, `34/34` tests pass (`181 ms`; `perf-hud/quality.test.ts` `2/2` in `2 ms`).
- `pnpm --filter @arcward/web exec vitest run src/quality.test.ts src/integration/quality-api.test.ts`: `2/2` files, `16/16` tests pass (`105 ms`).
- `pnpm --filter @arcward/web build`: pass (`258 ms`).
- `pnpm --filter @arcward/ui exec vitest run src/panels/perf-hud/panel.browser.test.ts src/a11y.browser.test.ts src/mount.browser.test.ts`: `3/3` files, `29/29` tests pass (`4.21 s`; `perf-hud/panel` `10/10` in `168 ms`, `a11y` `3/3` in `158 ms`, `mount` `16/16` in `2.69 s`; `ui active perf-hud: 0.030 ms/pass, 0.0020 ms/frame`; `ui panel perf-hud: 0.0008 ms/frame` vs `0.2 ms` budget; `ui cold mount: 0.785 ms`).
- `pnpm --filter @arcward/web exec vitest run src/app.browser.test.ts src/flags/ui-onboarding-and-privacy.browser.test.ts`: `2/2` files, `17/17` tests pass (`3.59 s`; `app` `8/8` in `2.46 s`, `ui-onboarding-and-privacy` `9/9` in `958 ms`).

# 2026-12-09 — Feature: PR Quality Guards in `@arcward/tool-check` (`Closes #3110`)

- **Agent:** `render-terrain` (`[antigravity gemini-flash-next]`)
- **Branch:** `antigravity/feat-tools-check-pr-quality-guards`
- **Issue:** `#3110`
- **Owned Files (`0` edits outside `tools/check` + this log):**
  - `tools/check/src/pr-quality-guards.ts`
  - `tools/check/src/cli.ts`
  - `tools/check/src/checks.test.ts`
  - `docs/log/2026-12-09-feat-tools-check-pr-quality-guards.md`

## What Was Built

Added `checkPrQualityGuards` (`tools/check/src/pr-quality-guards.ts`) wired into `runAll` in `tools/check/src/cli.ts` implementing 5 static PR quality rules with strict per-file / per-offset allowlists scoped strictly to pre-existing `origin/main` technical debt:

1. **`checkPassOrderUniqueness`:** Scans `packages/render/src/<feature>/*.ts` (`stripNonCode`) for `PASS_ORDER.clouds + N` assignments (`=|return|:`) and rejects duplicate offsets across feature directories outside `LEGACY_CLOUD_OFFSET_COLLISIONS` (`15, 18, 20, 38, 42, 48, 53`). Even on allowlisted offsets, any unlisted colliding feature is rejected immediately.
2. **`checkRenderPassHygiene`:** Scans `packages/render/src/<feature>/pass.ts` (`stripNonCode`) for:
   - standalone `beginRenderPass(` blocks whose remaining statements up to the enclosing block end lack `applySharedColorViewport(` — catching passes that call `applySharedColorViewport` only in `sharedColorPass` while omitting it in the standalone fallback branch (count-capped per file via `LEGACY_MISSING_VIEWPORT_PASSES`), and
   - raw `performance.now()` inside `encode(...)` bodies (capped strictly per file via `LEGACY_ENCODE_PERF_NOW_ALLOWLIST`).
3. **`checkRingGenProperty`:** Scans `packages/render/src/**` non-test `.ts` files (`stripNonCode`) for legacy `ring.gen` / `ring?.gen` property access instead of `ring.generator` (strictly capped via `LEGACY_RING_GEN_ALLOWLIST`).
4. **`checkWorldgenNonPotWrap`:** Scans `packages/worldgen/src/generators/*.ts` (`stripNonCode`) for unguarded `Math.floor(ctx.tilesAround0 / step)` or `Math.floor(tilesAround0 / step)` coarse-LOD wrapping (strictly capped via `LEGACY_WORLDGEN_NON_POT_WRAP_ALLOWLIST`).
5. **`checkForcedColorsButtons` & `checkForcedColorsStates`:** Share a single CSS-flattening scan (`scanForcedColorsCss`) across runtime `.ts`/`.css` files under `apps/web/src` and `packages/ui/src` (preserving template `${...}` line offsets and handling `:where()`, `:is()`, `:not()`, `:has()` CSS specificity):
   - flags `@media (forced-colors: active)` `.aw-*` button rules styled with `Canvas`/`CanvasText` instead of `ButtonFace`/`ButtonText` (`LEGACY_FORCED_COLORS_BUTTON_ALLOWLIST`),
   - flags `@media (forced-colors: active)` low-specificity rules overridden by higher-specificity `:hover`, `:disabled`, `[aria-pressed]`, `[data-active]`, or `[data-enabled]` visual rules outside forced-colors without matching specificity inside (`LEGACY_FORCED_COLORS_SPECIFICITY_ALLOWLIST`), and
   - flags interactive `@media (forced-colors: active)` UI files lacking a `:focus-visible` rule using `Highlight` (`LEGACY_FORCED_COLORS_FOCUS_ALLOWLIST`), while skipping display-only HUD overlays without buttons/focus/hover controls.

All 3 render checks share a single walk/read pass (`scanRenderDirectory`) and both Rule 5 checks share a single CSS parse pass (`scanForcedColorsCss`), keeping total runtime well under the `< 500 ms` budget.

## Checks & Measurements

Rebased onto `origin/main` (`54e2db93`) with hardened `#8712` guards:

- **Biome (`./node_modules/.bin/biome check` on `cli.ts`, `pr-quality-guards.ts`, `checks.test.ts`, log):** `Checked 4 files` (`0` errors, `0` warnings).
- **Typecheck (`./node_modules/.bin/tsc -p tools/check/tsconfig.json --noEmit`):** Exit code `0` (`0` errors).
- **Vitest (`./node_modules/.bin/vitest run --root tools/check`):** `10 passed (10)` files, `68 passed (68)` tests in `5.98s` (`src/checks.test.ts` `27` tests incl. `8/8` `PR quality guards (#3110)` in `466ms`).
- **Timing (`checkPrQualityGuards` standalone Node invocation on `54e2db93`):** `{ errCount: 0, ms: 270.77 }` (`< 500 ms` budget).
- **Full CLI (`node tools/check/src/cli.ts`):** `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`.
- **Web app bundle (`vite build` in `apps/web`):** Exit code `0` (`1863 modules transformed`, built in `1.13s`).

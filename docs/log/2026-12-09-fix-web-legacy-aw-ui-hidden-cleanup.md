# Session Log: Burn Down Legacy `.aw-ui[hidden]` Selectors on `origin/main` (`#5106`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`render-post`)
- **Date:** 2026-12-09
- **Issues:** `Refs #1844, #5106`
- **Branch:** `antigravity/fix-web-legacy-aw-ui-hidden-cleanup`

## Summary of Changes

Removed legacy `.aw-ui[hidden]` selectors and `[hidden]` attribute checks across all `9` disjoint runtime modules on `origin/main` (strictly excluding files touched by open PRs: `chord-drive/boot.ts` `#2287`, `quick-jump/boot.ts` & `overlooks/boot.ts` `#2190`, `flag-hub/boot.ts` `#2276`, `weather/boot.ts` `#2284`, and `tools/check/*` `8e3bd4c2`):

1. `apps/web/src/arch-sightlines/{math.ts,overlay.ts,overlay.browser.test.ts}`: dropped `.aw-ui[hidden]` selector and `cachedUiRoot.hasAttribute('hidden')` Clean View check; verified `.aw-ui[hidden]` alone does not block `KeyO` while `.aw-ui.aw-clean` suppresses it (`3/3` Chromium).
2. `apps/web/src/system-space/{boot.ts,boot.test.ts}`: replaced `.aw-ui.aw-clean, .aw-ui[hidden]` with `.aw-ui.aw-clean` and `[aria-modal="true"]:not([hidden])` modal check; verified `.aw-ui.aw-clean` vs `.aw-ui[hidden]`.
3. `apps/web/src/caves-lighting/{boot.ts,boot.test.ts}`: removed `.aw-ui[hidden]` fallback and added `[aria-modal="true"]:not([hidden])` check; updated regression test.
4. `apps/web/src/fauna/{guide.ts,boot.test.ts}`: removed `.aw-ui[hidden]` fallback; updated regression test.
5. `apps/web/src/lore-decoder/{boot.ts,boot.test.ts}`: removed `.aw-ui[hidden]` fallback alongside existing `.aw-ui.aw-clean` + `[aria-modal="true"]:not([hidden])`; updated regression test.
6. `apps/web/src/scale-guide/{boot.ts,overlay.ts,boot.test.ts}`: removed `.aw-ui[hidden]` from hotkey guard and overlay `syncVisibility()`; updated regression test.
7. `apps/web/src/weather/hud.ts`: removed `.aw-ui[hidden]` fallback while preserving `.aw-ui.aw-clean` (`weather/boot.ts` untouched for `#2284`).
8. `apps/web/src/ecology/{boot.ts,boot.test.ts}`: removed `.aw-ui[hidden]` fallback alongside existing `.aw-ui.aw-clean` + `[aria-modal="true"]:not([hidden])`; updated regression test.
9. `apps/web/src/survival/{boot.ts,boot.test.ts}`: replaced `.aw-ui.aw-clean, .aw-ui[hidden]` with `.aw-ui.aw-clean` and `[aria-modal="true"]:not([hidden])` modal check; updated regression test.

## Verification

- `pnpm exec biome check`: PASS (`43` targeted files, `0` warnings/errors).
- `pnpm --filter @arcward/web exec tsc --noEmit` & `pnpm --filter @arcward/ui exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`128 passed (128)` files, `646 passed (646)` tests, `6.93s`).
- `pnpm --filter @arcward/ui exec vitest run --project node`: PASS (`50 passed (50)` files, `187 passed (187)` tests, `1.16s`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/arch-sightlines/overlay.browser.test.ts`: PASS (`1/1`, `3/3`, `44ms`).
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS (`797ms`).

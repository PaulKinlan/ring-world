# 2026-12-08 — Adaptive luminance HUD scrim (`#166`)

- **Agent:** Antigravity (`light` / `hydrogen-l-tf-xhigh`)
- **Branch:** `antigravity/feat-166-ui-adaptive-scrim`
- **Issue:** Refs `#166` (implements `ui-adaptive-scrim` adaptive HUD scrim behind `?flags=ui-adaptive-scrim`; keeps `#166` open for the follow-up HTML-in-canvas callout milestone)
- **Spec:** `PR #772` (`docs/tasks/ui-adaptive-scrim.md`, open for Paul/planning review)

## What changed

1. **`@arcward/ui` (`packages/ui/src/{scrim.ts,style.ts,types.ts,mount.ts,index.ts}`)**
   - Added `SCRIM_ALPHA_MIN = 0.74`, `SCRIM_ALPHA_DEFAULT = 0.78`, `SCRIM_ALPHA_MAX = 0.88`, `scrimAlphaForLuminance(sceneLuminance?)`, `formatScrimAlpha`, and `parseDatasetLuminance` in `scrim.ts`.
   - Contrast floor derivation (`style.test.ts` over `#ffffff` backdrop): at `0.70`, `.aw-badge[data-status="warn"]` drops to `4.43:1` (< WCAG AA `4.5:1`), while `0.74` clears `>= 4.98:1` across `--aw-text`, `--aw-dim`, `--aw-accent`, and all `ok`/`warn`/`over` badges over both `#ffffff` and `#000000`.
   - Added optional `UiState.sceneLuminance?: number` (`types.ts`), wired `--aw-bg: rgb(10 13 20 / var(--aw-bg-alpha, 0.78));` (`style.ts`), and synced `--aw-bg-alpha` on `host.style` inside `mountUi` `flush()` (`mount.ts`, throttled by `UI_UPDATE_MS = 250` and skipping unrelated panel re-renders when only `sceneLuminance` changes; `@media (prefers-reduced-transparency: reduce)`, `(prefers-contrast: more)`, and `(forced-colors: active)` override `--aw-bg` cleanly via CSS).
   - Added unit and WCAG 2.2 AA / mount tests in `scrim.test.ts`, `style.test.ts`, `mount.browser.test.ts`, and `a11y.browser.test.ts`.
2. **`@arcward/web` (`apps/web/src/flags/ui-adaptive-scrim{.ts,.browser.test.ts}`)**
   - Added `?flags=ui-adaptive-scrim` feature flag lazily loading `@arcward/light` (`lightAtInto`, `createLightSample`) and `@arcward/ui` inside `apply(app)` (zero eager boot-bundle growth), evaluating `sceneLuminanceFromLight` zero-alloc across `squares`, `orbital`, and `artificial` (`repairedMask`) schemes, and cleanly clearing state on teardown without modifying `ui-onboarding-and-privacy.ts` or `packages/core`.

## Verification & measurements

All checks run on the final working tree before commit (silent headless `chromium-isolated` for browser specs):

- `pnpm exec biome check` (11 touched files): `Checked 11 files in 32ms. No fixes applied.`
- `pnpm --filter @arcward/ui run typecheck` & `pnpm --filter @arcward/web run typecheck`: PASS
- `pnpm --filter @arcward/web run build`: PASS (`369 modules`)
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`
- `pnpm --filter @arcward/ui exec vitest run --project node`: `14/14` files, `65/65` tests PASS (`234 ms`, including `scrim.test.ts` and `style.test.ts` contrast checks across `0.74` / `0.78` / `0.88`)
- `pnpm --filter @arcward/web exec vitest run --project node`: `32/32` files, `197/197` tests PASS (`5.38 s`)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/a11y.browser.test.ts src/mount.browser.test.ts src/mobile-layout.browser.test.ts`: `3/3` files, `43/43` tests PASS (`3.99 s`; `ui: 0.123 ms per update pass, 0.0082 ms per frame`, max panel cost `0.0021 ms per frame`; `a11y` passes WCAG 2.2 AA over `#ffffff` and `#000000` at `sceneLuminance: 0` (`0.74`) and `1` (`0.88`) across `--aw-scale` `0.75..2.0`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/ui-adaptive-scrim.browser.test.ts`: `1/1` file, `2/2` tests PASS (`1.75 s`)

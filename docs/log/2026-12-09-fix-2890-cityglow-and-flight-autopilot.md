# 2026-12-09 — Fix #2890 (`cylinder-cityglow` & `flight-autopilot` regressions + `#2966` `forced-colors` rebase)

- **Agent / Model:** Antigravity (`player-controller`, model `hydrogen-l-tf-high`; rebased & finalized by `ui-craft`, `[antigravity gemini-flash-next]`)
- **Branch:** `antigravity/fix-2890-cityglow-and-flight-autopilot` (`Refs #2890, #3023`; incorporates `#2966`)
- **Owned files (`8` total):**
  - `packages/render/src/cylinder-cityglow/model.ts`
  - `packages/render/src/cylinder-cityglow/pass.ts`
  - `packages/render/src/cylinder-cityglow/pass.test.ts`
  - `packages/render/src/cylinder-cityglow/pass.browser.test.ts`
  - `apps/web/src/flight-autopilot/model.ts`
  - `apps/web/src/flight-autopilot/boot.ts`
  - `apps/web/src/flight-autopilot/flight-autopilot.test.ts`
  - `docs/log/2026-12-09-fix-2890-cityglow-and-flight-autopilot.md`

## What changed

1. **`cylinder-cityglow` (`#2842` fixes):**
   - Replaced per-frame `makeSkyCameraSetup` allocation with zero-alloc `writeSkyCameraUniforms` into `scratch.skyUniforms` and reused `scratch.result` in `packCylinderCityglowInto` (`0` heap allocations on active and skipped frames).
   - Removed `lastEncodeCpuMs` and all `performance.now()` calls inside `CylinderCityglowPass.encode()`, added `!ctx.frameUniforms` guard, called 5-arg `applySharedColorViewport`, and wrapped standalone fallback in nested `try/finally`.
   - Updated `pass.browser.test.ts` to measure via `@arcward/perfkit` `measureBudget` (`normalisedMs`, `0` software skips, `0` raw `performance.now()`).
2. **`flight-autopilot` (`#2843` fixes):**
   - Guarded capture-phase `Escape` cleanly via `../keyboard-guards.ts` (`shouldHandlePanelEscape`, `isEditableKeyTarget`, `hasOpenModalDialog`, `isCleanViewActive`, `defaultPrevented`, `repeat`, IME `229`, modifiers, foreign `dialog[open]`/`[aria-modal="true"]`) and added `defaultPrevented` guards in `model.ts`.
   - Added native `<dialog>` `'close'` event listener syncing `open`/`aria-expanded` and Clean View focus suppression (`!isCleanViewActive(doc)`), plus reset `open = false` inside `stop()`.
   - Guarded `.aw-fa-dialog` backdrop clicks with `getBoundingClientRect()` so `padding: 16px` clicks do not dismiss the dialog.
   - Completed `@media (forced-colors: active)` styling on `origin/main` (`#2966`) + `#2890`: explicit `ButtonFace`/`ButtonText`/`ButtonBorder` on buttons (`.aw-fa-pill`, `.aw-fa-pill[data-active="true"]`, `.aw-fa-quick-off`, `.aw-fa-btn`, `.aw-fa-chip`, `.aw-fa-close`, `.aw-fa-switch`) with matching `(0,2,0)`/`:hover` and `(0,3,0)` active-hover specificity, `.aw-fa-strip-badge[data-strip-kind]` `(0,2,0)`, `.aw-fa-guard-text[data-guard-state="steering"]` `(0,2,0)`, `.aw-fa-corridor-layout`, `.aw-fa-section-label`, `.aw-fa-title`, `.aw-fa-kbd`, `.aw-fa-sub`, `.aw-fa-btn-desc`, `.aw-fa-hint`, `.aw-fa-status`, and `:focus-visible` `Highlight` across all interactive controls.

## Verification (rebased onto `origin/main` @ `88b74c2b`)

- `pnpm exec biome check packages/render/src/cylinder-cityglow/ apps/web/src/flight-autopilot/` — PASS (`9` files, `0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit` & `pnpm --filter @arcward/web exec tsc --noEmit` — PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/cylinder-cityglow/` — PASS (`7/7`, `[cylinder-cityglow] packCylinderCityglowInto normalised=1323.5 ns/frame (0.00132 ms)`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/cylinder-cityglow/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` — PASS (`2/2` files, `3/3` tests in `2.35s`, `1080p high frame CPU: norm=0.0358 ms`, `factor=1.00`, `f16=true`, `software=false`)
- `pnpm --filter @arcward/web exec vitest run --project node src/flight-autopilot/` — PASS (`11/11`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flight-autopilot/flight-autopilot.browser.test.ts` — PASS (`1/1` file, `2/2` tests in `1.98s`)
- `node tools/check/src/cli.ts` — PASS (`16/16` checks)
- `pnpm --filter @arcward/web run build` — PASS (`1,775` modules, `1.21s`)

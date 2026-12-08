# 2026-12-08 — `fix-580-ui-lifecycle-a11y-nan` (#580)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix` swarm worker)
- **Branch:** `antigravity/fix-580-ui-lifecycle-a11y-nan`
- **Issue:** #580 (proactive bug, a11y & lifecycle audit of `packages/ui/src/**`, 100% disjoint from PR #477)

## Audit findings & fixes

1. **Post-destroy timer/rAF resurrection & leaks:**
   - `packages/ui/src/mount.ts`: added `destroyed` guard across `toast`, `schedule`, `update`, `flush`, `applyHud`, `toggleCleanView`, `focusPanel`, `syncLock`, `onKey`, `sink.write`, and `destroy()`; cleared `host` event listeners on `destroy()`. Prevents late async callbacks or `sink.write()`/`toggleHud(true)` from leaking timers or restarting `perf-hud`'s rAF/interval loop after teardown.
   - `packages/ui/src/panels/touch-controls/panel.ts`: tracked the keyboard/SR activation `TAP_MS` timer (`tapTimer`/`tapActive`), cancelling it on `pointerdown` (so an expiring tap never releases a finger hold early), on `releaseAll()` (`blur` / `RELEASE_GAME_INPUT_EVENT`), and on `destroy()` (releasing active virtual actions immediately with zero post-destroy callbacks). Guarded `drawStick` against non-finite / `<= 0` `radiusPx` and updated stick diameter when `radiusPx` changes.
   - `packages/ui/src/panels/perf-hud/panel.ts`: added `destroyed` guard to `start()`, `tick()`, and `copyBtn`'s async clipboard handler so settling after `destroy()` never leaks `copyResetTimer` or mutates detached DOM.

2. **Keyboard focus & modal dialog a11y fixes:**
   - `packages/ui/src/mount.ts`: replaced bare `:not([hidden])` selectors in clean-view restore focus and `focusPanel` with `firstFocusable` (`!el.hidden && !el.closest('[hidden]') && !el.disabled`) so exiting clean view from `Show UI` never silently fails on controls inside hidden panels/collapsed bodies; blocked `KeyH` clean-view toggle while a modal `<dialog open>` is active.
   - `packages/ui/src/panels/mobile-menu/panel.ts`: guarded `openSheet()` with `sheet.isConnected`, tracked `isOpen`/`deactivating`, and restored keyboard focus to the invoking `Menu` button when closing the modal dialog (WAI-ARIA Dialog APG) without stealing focus during `deactivate()`.

3. **`NaN` / `Infinity` / `0 ms` & slider edge-case guards:**
   - `packages/ui/src/format.ts`: guarded `formatLength`, `formatDuration`, `formatGravity`, `formatScale`, `formatDayClock`, `formatMs`, `formatBytes`, `sliderToScale`, and `scaleToSlider` against `NaN`, `±Infinity`, and out-of-range inputs.
   - `packages/ui/src/panels/perf-hud/frames.ts`, `metrics.ts`, `panel.ts`: rejected `NaN`/`Infinity`/negative samples in `FrameRing.push` and `MetricStore.add`, ignored `dt <= 0` in rAF `tick()`, and guarded `s.mean > 0` before `1000 / s.mean` so `"Infinity fps"` and `aria-valuenow="NaN"` cannot occur.
   - `packages/ui/src/panels/time/panel.ts`: normalized `dayFraction` modulo `1` (matching `formatDayClock`) and sanitized non-finite/negative `timeScale`; ended any active drag on the other slider in `pointerdown` before starting a new drag.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/ui typecheck`: PASS.
- `pnpm --filter @arcward/ui lint`: PASS.
- `TURBO_SCM_BASE=origin/main pnpm check`: PASS across `@arcward/ui` (Node + Chromium isolated tests, including new `mount-lifecycle.browser.test.ts` and WCAG `a11y.browser.test.ts`) and affected `@arcward/web`.

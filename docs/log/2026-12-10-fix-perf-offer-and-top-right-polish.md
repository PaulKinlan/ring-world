# 2026-12-10: fix-perf-offer-and-top-right-polish

Tool: Antigravity (`ui-craft`, gemini-flash-next).

## What changed

Follow-up polish from the read-only UX audit of `perf-offer` and `.aw-top-right`:

1. **`lighter-graphics-offer` (`apps/web/src/perf-offer/`):**
   - Removed the `10_000 ms` `spanMs` clamp in `offer.ts` (`Math.min(t - lastT, MAX_SPAN_MS)`): when a worker `render.interval` flush slips past `10 s` under heavy CPU/compositor load, `count` still covers the full elapsed time, so clamping `spanMs` to `10 s` inflated `lastFps = (count * 1000) / spanMs` past the `< 45 fps` bar. Now `offer.ts` passes `t - lastT` directly and resets on non-positive/non-finite deltas.
   - Repositioned `#aw-lighter-graphics-offer` in `card.ts` from `bottom: max(64px, ...)` to `top: max(64px, env(safe-area-inset-top, 0px))` centered below the Compass so it never collides with `#aw-hud-dock` when toasts/captions lift `#aw-hud-dock` (`bottom: 72px`) or open dock popovers upward.
   - Added bounded viewport height (`max-height: calc(100dvh - 80px); overflow-y: auto; overscroll-behavior: contain`) so short viewports (`844x390` landscape) never clip the card.
   - Added a scoped ref-counted `<style id="aw-lighter-graphics-offer-style">` with full 5-selector Clean View hiding (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`, `.aw-ui.aw-clean`), `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, and active-card replacement cleanup (`WeakMap<Document, () => void>`).
   - Added capture-phase `Escape` dismiss (via shared `shouldHandlePanelEscape` + `doc.pointerLockElement == null` guard so freeing the pointer never closes the card) and a header `×` dismiss button (`[data-action="dismiss"]`). Session dismissal suppresses repeat popups for the visit without writing a 30-day lockout in `arcward.lighter-graphics.v1`.

2. **`.aw-top-right` pill halo & top-layer `<dialog>` height (`packages/ui/src/panels/`):**
   - `help/panel.ts` (`HELP_CSS`) and `options/panel.ts` (`OPTIONS_CSS`): cleared `.aw-panel` outer border/background/blur/shadow (`background: transparent; border: 0; box-shadow: none; backdrop-filter: none;`) to eliminate the double-border halo around `.aw-help-trigger` / `.aw-opt-trigger`, and added matching pill shadow (`0 4px 14px rgb(0 0 0 / 0.45)`) matching `tool-dock` and `world-lab`.
   - `tool-dock/panel.ts` (`TOOL_DOCK_CSS`) and `world-lab/panel.ts` (`WORLD_LAB_CSS`): removed the underlying canvas HUD `-140px..-328px` height shrinks on `dialog.aw-tooldock-dialog` and `dialog.aw-worldlab-dialog` (`max-height: calc(100dvh - 36px)` now matches `help` and `options`, since `showModal()` opens in the top layer), and added Clean View rules on `dialog.aw-worldlab-dialog`.

## Tests

- `apps/web/src/perf-offer/card.test.ts` (new Node test): CSS assertions (`top`, `max-height`, 5 Clean View selectors, `forced-colors`), `Escape` ignored under `pointerLockElement` / open modal `<dialog>`, active-card listener/style cleanup on replacement, and `onDismiss` firing on `Escape`.
- `apps/web/src/perf-offer/offer.browser.test.ts`: delayed `15_000 ms` `30 fps` flushes trigger cleanly without being masked, top-center geometry below Compass (`top >= 63`, `bottom <= height - 80`), Clean View `display: none`, `Escape` session-dismiss without writing 30-day storage, `844x390` `max-height: 310px`, and `×` dismiss.
- `packages/ui/src/panels/help/panel.test.ts`, `options/panel.test.ts`: assert `border: 0; box-shadow: none` on `.aw-panel.aw-p-help` / `.aw-panel.aw-p-options`.
- `packages/ui/src/panels/tool-dock/panel.test.ts` & `panel.browser.test.ts`, `packages/ui/src/panels/world-lab/panel.test.ts` & `panel.browser.test.ts`: assert `max-height: calc(100dvh - 36px)`, absence of `-196px`/`-328px` shrinks, and full `354px` (`>= 340px`) height at `844x390` landscape even with captions, toast, and banners present.

## Checks

- Typecheck (`@arcward/ui`, `@arcward/web`), Biome lint, `tools/check` (18/18), and Node tests
  (`--repeats 10` on touched specs + `pnpm check --browser=none`) pass.
- Full `pnpm check passed on 262f3600f in 38 s` (`origin/main` `353d0117a` merged):
  - `18/18` repo checks (2.7 s)
  - `@arcward/ui:test:node`: 65/65 files, 322/322 tests
  - `@arcward/web:test:node`: 272/272 files, 1543/1543 tests
  - `@arcward/ui:test:browser`: 53/53 files, 289/289 tests
  - `@arcward/web:test:browser`: `chromium-isolated` 96/96 files, 257/257 tests; `vitest.copy`
    22/23 files, 72/74 tests (2 pre-existing skips in `skeleton-shared.browser.test.ts`).

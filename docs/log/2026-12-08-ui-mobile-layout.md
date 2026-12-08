# 2026-12-08 ui-mobile-layout (#382)

Tool: Claude Code, Opus 5.5 (project thread "Lay out the menus for phones").

## What I did

- `packages/ui/src/mobile-layout.ts`: when the phone layout applies (coarse pointer and a
  short side under 500 CSS px), the thumb-zone geometry, which panels go where, and the
  phone CSS (all under `.aw-ui.aw-phone`, so nothing changes without it).
- `packages/ui/src/panels/mobile-menu/panel.ts`: the Menu button (48 px, top right) and the
  sheet, a native modal `<dialog>` (focus trap, inert page, labelled Close, Escape and the
  Android back gesture close it, a tap on the backdrop too). It moves the existing panel
  elements into the sheet and back (comment placeholders), so the panels are unchanged.
  Survey readout goes top centre, hints bottom centre (top in portrait), toasts top centre.
  Adds a Quality row (Low / High through `?q=`). A dot on the Menu shows while the
  first-run privacy notice is unread.
- Opening the menu releases the stick, the look finger and held buttons by dispatching a
  window `blur` (input's own release path); found issue #416 asks for a public API.
- `controls-hint`: touch wording on a phone with the layout on, with new hint ids so the
  touch hints show once even if the laptop ones were dismissed.
- `UiApi.mobileLayout?: boolean` (optional, default off). Flag file
  `apps/web/src/flags/ui-mobile-layout.ts`; `apps/web/src/integration/mobile-layout-api.ts`
  passes it into the overlay. Workbench: `?phone=1`.
- Proposed decision `docs/decisions/2026-12-08-phone-menu-layout.md` (placements, and the
  privacy notice behind the Menu with a dot).

## Checked

- `packages/ui/src/mobile-layout.browser.test.ts` (14 tests): no overlay box enters a thumb
  zone at 844x390, 932x430, 740x360 and 390x844 (HUD shown, a survey showing, hints and
  the first-run notice up), long toasts included; every M1 control and Quality are in the
  sheet; dialog labelled, focus inside, Escape and Close shut it; opening releases a held
  touch button and keys in the sheet never reach the window; the layout undoes itself when
  the viewport grows; nothing happens on a fine pointer or without the flag.
- `ui.update` + flush in the phone layout: 0.024 ms per update in headless Chromium (budget
  1 ms; the test fails only at 10 ms).
- `pnpm vitest run` in packages/ui: 99 passed. One run had a perf-hud timing failure that
  did not repeat (found issue #417). Typecheck and biome clean in ui and web.
- Laptop layout: workbench screenshots before and after differ only in the live perf HUD
  graph, which also differs between two runs of `main`; release and collapsed shots are
  pixel-identical.
- Screenshots (Playwright, `isMobile` + `hasTouch`, device scale 2, workbench `?phone=1`)
  are in `docs/log/2026-12-08-ui-mobile-layout/`.

- Review fixes (Copilot, 6 threads): corner areas no longer catch thumbs below 640x520,
  hints stack under the survey in portrait (no overlap, tested), hint wording follows
  layout changes, focus stays in the sheet after self-blurring buttons, M/R/T/K open
  the sheet first.
- Preview (after merging main with mobile-shell): Playwright as a phone (844x390,
  `isMobile`, `hasTouch`) on
  `https://claude-project-thread-moxn43-arcward.kinlan-test.workers.dev/?flags=mobile-shell,input-touch-and-drag-look,ui-mobile-layout`:
  Tap to start, then the Menu, hints and touch pad as on the workbench; the sheet opens
  over the running game (`preview-844x390-*.png`).

## Left to do

- A look on Paul's real phone (bench-phone-report or the preview link above).
- mobile-shell's "back to full screen" button (middle of the right edge, only after
  leaving full screen) sits in the right thumb zone; not changed here.

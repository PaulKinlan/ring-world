# 2026-12-15 fix-6592: avoid audio-captions vs craft overlap at 844x390 fine-pointer HUD

Who: [antigravity render-taa]. Issue #6592.

Started on `origin/main@ceac33547`.

## Root cause

In `packages/ui/src/panels/audio-captions/panel.ts`, `.aw-ui:not(.aw-phone) .aw-panel.aw-p-audio-captions` previously stayed fixed-centered at `bottom: 18px; left: 50%; transform: translateX(-50%)` down to `720px` width, with a `188px` minimum width (`width: min(28em, max(188px, calc(100dvw - 676px)))`).

At `844x390` with a fine pointer (`.aw-phone` absent):
- `188px` centered at `x = 422` spans `[328, 516]`.
- `craft` inside `.aw-bottom-right` (with `bottom: 12px; right: 12px` and `max-width: min(27.5em, calc(100dvw - 24px))` = `385px`) measures ~`355.5px` wide (`x = 476.5..832`).
- Thus `.aw-p-audio-captions` overlapped `craft` horizontally by ~`40px` (`x = 476.5..516`).
- Even with both bottom corners narrower, `844 - 24 - 24 - 2*385 = 26px`, leaving too little center room between `.aw-bottom-left` and `.aw-bottom-right`.

## Changes

- `packages/ui/src/panels/audio-captions/panel.ts` (`AUDIO_CAPTIONS_CSS`):
  - Raised the desktop fixed-center breakpoint to `@media (min-width: 1140px)` with `width: min(28em, calc(100dvw - 818px))` (`2 * 12px` outer margin + `2 * 385px` bottom-corner areas + `2 * 12px` inner gap = `818px`, yielding >= `322px` center lane at `1140px` and maintaining >= `12px` clearance from `.aw-bottom-left` and `.aw-bottom-right`).
  - Expanded the bottom-left flow docking rule to `@media (min-width: 641px) and (max-width: 1139px)` (`position: static; left: auto; bottom: auto; transform: none; align-items: flex-start; width: fit-content; max-width: 100%`, left-aligned `.aw-cap-list`, `.aw-cap-pill`, and `.aw-cap-controls`). Because `audio-captions` mounts in `.aw-bottom-left` (`order: 56` above `time` `order: 0`), docking in flow keeps it strictly inside `.aw-bottom-left` (<= `385px` wide, >= `79.5px` horizontal clearance from `.aw-bottom-right` at `844px`), bounded below `--aw-tl-h` by `.aw-bottom-left`'s existing `max-height` + `overflow-y: auto` (`packages/ui/src/style.ts`), and preserves canvas pass-through (`:not(.aw-p-audio-captions)` `pointer-events: none` rule).
- `packages/ui/src/panels/audio-captions/captions.test.ts`:
  - Added Node unit test verifying the `>= 1140px` center-width bound (`calc(100dvw - 818px)`), `641px..1139px` bottom-left flow docking, and absence of the old `max(188px, calc(100dvw - 676px))` rule.
- `packages/ui/src/panels/audio-captions/captions.browser.test.ts`:
  - Added fine-pointer (non-`.aw-phone`) Chromium layout regression tests at `844x390` and `1024x768` with `craft` active (`setCraftTier` provided, `telemetry: true`, `gpc: false`) plus active caption cues, asserting zero overlap with `craft`, `time`, `telemetry-notice`, `mode`, `compass`, and `ring-picker` and verifying captions stay inside `bottomLeft` bounds.

## Verification

- Biome check: `pnpm exec biome check --write packages/ui/src/panels/audio-captions/panel.ts packages/ui/src/panels/audio-captions/captions.test.ts packages/ui/src/panels/audio-captions/captions.browser.test.ts` -> Checked 3 files, 0 errors.
- Node tests: `pnpm --filter @arcward/ui test:node` -> 73/73 files, 372/372 tests passed (including 7 tests in `captions.test.ts`).
- Off-GPU Stage 1 check (`--browser=none`) and Stage 2 Chromium check (`pnpm check --strict` with `captions.browser.test.ts`) pending below.

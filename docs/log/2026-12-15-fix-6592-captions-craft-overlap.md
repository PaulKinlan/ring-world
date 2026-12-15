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
- Stage 1 (`0` Chromium, `8444d292d`): `env -u CI pnpm check --strict --browser=none` -> `pnpm check passed on 8444d292d in 52 s` (`repo checks` 24/24, `@arcward/ui` `lint` 329 files / `typecheck` / `test:node` 73/73 files 372/372 tests, `@arcward/web` `typecheck` / `build` / `test:node` 472/472 files 2871/2871 tests, `bundle-budget: passed`).
- Stage 2 (`d12243840`, merged cleanly onto `origin/main@1559ed2cd`, `0` reruns): `env -u CI pnpm check --strict` -> `pnpm check passed on d12243840 in 43 s` (`repo checks` 24/24 in `5.8 s`, `affected` 7/7 in `30.68 s` incl. `@arcward/web` 473/473 files / 2885/2885 tests, `bundle-budget: passed`, `@arcward/ui:test:browser` 57/57 files / 334/334 tests in `5.4 s` uncached with `captions.browser.test.ts` 8/8 in `168ms`).

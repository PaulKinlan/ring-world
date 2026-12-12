# 2026-12-12 — Fix #5334: Raise Core HUD Base Typography & Status Badge Floor

- **Issue:** #5334 (`ui: core HUD base type 13px and status badges about 10px are below the readable floor`)
- **Author:** Antigravity (Gemini)
- **Branch:** `antigravity/fix-5334-hud-readable-type`

## Changes

- `packages/ui/src/style.ts`:
  - Raised `.aw-ui` base font size from `calc(0.8125rem * var(--aw-sc))` (`13px` at scale 1) to `calc(0.875rem * var(--aw-sc))` (`14px` at scale 1) and `line-height` from `1.38` to `1.45` (within the `1.4–1.6` target range).
  - Raised `.aw-badge` font size from `0.78em` (`~10.1px` inside `.aw-hud`) to `max(0.82em, 0.6875rem)` so status badges (`OK`, `WARN`, `OVER`) never drop below `11px` at default root font size while continuing to scale proportionally at higher `--aw-scale` values.
  - Updated vertical clearance rules that depended on the previous `13px/1.38` rhythm so all desktop (`1440×900`, `1280×720`) and mobile (`390×844`) non-overlap invariants hold cleanly with the taller typography:
    - `.aw-toast` clearance above audio captions (`64px/116px/152px` → `72px/126px/164px`).
    - `.aw-p-perf-hud` right-rail `--aw-rh-*` height estimates and base offset (`116px` → `124px`).
    - `.aw-top-right > .aw-p-building` / `.aw-digging-hud` `min-height` (`150px` → `120px`, matching `play-controls-layout.browser.test.ts`'s 120 px scroll floor) so tool panels scroll internally rather than overlapping `.aw-p-telemetry-notice` at `1280×720`.
    - `@media (max-width: 640px)` `.aw-area` gap (`4px`) and `.aw-panel` padding (`0.42em 0.62em`) so stacked panels fit inside `390×844` without shrinking font size.
- `packages/ui/src/style.test.ts` & `packages/ui/src/a11y.browser.test.ts`:
  - Added static CSS and computed-style regression assertions verifying `.aw-ui` base size `>= 14px`, line-height ratio in `1.4..1.6`, and every visible `.aw-badge` computed size `>= 11px`.
- `packages/ui/src/layout-overlap.browser.test.ts` & `packages/ui/src/mount.browser.test.ts`:
  - Updated the toast resting clearance assertion (`64px` → `72px`) and `--aw-rh-*` custom property expectations (`120px`/`64px`/`246px`/`56px`) to match the `0.875rem/1.45` vertical rhythm.

## Verification

- `CI=true pnpm --filter @arcward/ui test` (all 129 files — Node + Chromium layout, mobile, mount, play-controls, and WCAG 2.2 AA a11y tests).
- `CI=true pnpm check` on final commit before marking PR ready.

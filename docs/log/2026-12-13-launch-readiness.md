# 2026-12-13 Launch readiness: state, decisions and tasks

Thread "Get ready for launch" (Claude Opus 5.5). Paul asked to start on the larger
remaining items; this one covers the before-launch checklist (#4856), accessibility
settings (#4857) and persistent storage (#4858).

## State found

- #4858 persistent storage: done (PR 5016). `navigator.storage.persist()` after the
  first meaningful save, status in Options, attached on every HUD page.
- #4857 accessibility: key, mouse and gamepad rebinding (PRs 5023, 5049) are in the
  default Options and the Controls Guide; colour-blind-safe palettes and shape
  markers (PR 5037) are always on in the atlas and minimap. Gap: the field of view
  slider (PR 5032) is only in the options drawer, which is off by default.
- #4856 checklist: tracked in `docs/ops/public-launch-checklist.md` (PR 5578).
  Identity for shared edits is built (#4859, PR 5568). A CSP is enforced in
  production; no Trusted Types; Permissions-Policy only grants compute-pressure. No
  player reporting, no privacy or terms pages.

## Decisions (Paul, cards, 2026-12-13)

- Sector names are never filtered: `2026-12-13-sector-names-never-filtered`.
- All documented recommendations for the 26 open design choices accepted: one record
  each, `2026-12-13-<id>-*.md`. (The card said 30; the real count is 26.)

## Tasks written (wave 31, milestone "launch")

`launch-fov-in-options`, `launch-security-headers`, `launch-player-reports`,
`launch-privacy-and-terms`, `launch-generator-freeze-prep`.

## Trademark

Preliminary web search recorded in `docs/reviews/2026-12-13-arcward-name-search.md`;
a register search is still owed.

## Built here: launch-fov-in-options (#5896)

`apps/web/src/options-drawer/fov-options.ts` adds a Field of View row (50 to 110
degrees, reset to 80) to every `dialog.aw-opt-dialog` without one, right after Look
Sensitivity in Controls (or a Camera section when there is no Controls section). It
skips the options drawer, which has its own slider. It reuses `fovDeg` in
`arcward.options.v1` through `saveOptionsPreferences`, which keeps the other writers'
keys, so there is no new storage and no `SAVE_SPECS` change. Changes call
`app.setFov` and send `arcward:camera-fov`; the row also follows that event from the
drawer. Attached in `skeleton/wire.ts` beside the bindings editor (HUD pages only).
Same branch and pull request as the docs because this thread can push to only one
branch. Tests: `fov-options.browser.test.ts`, 4 of 4 passed in Chromium.

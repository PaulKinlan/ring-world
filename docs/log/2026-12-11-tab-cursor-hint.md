# 2026-12-11: a more prominent "Tab shows the cursor" hint (#4831)

Tool: Claude Code (Fable 5.2), thread "Fix the playtest feedback issues".

## What changed

The pointer-lock hint was a small dim pill at the top centre, right under Chrome's own "To show
your cursor, press Esc" banner, and read like a footnote to it.

- `packages/ui/src/mount.ts`: the hint is now a key cap and one action, "Tab Show cursor",
  with "Hold Alt to peek" small beneath. "Esc to exit" is gone: Chrome already says it. It
  stays 8 s for the first three locks (`aw-lock-hint-seen` in the UI storage), then 3.5 s as
  before. When pointer lock ends with no key of ours in the last 400 ms while the page still
  has focus (the browser swallows Esc, so this is how Esc looks), a one-time toast says
  "Tip: press Tab to show the cursor without leaving the game."
- `packages/ui/src/style.ts`: placed at 62% of the view height (below the centre reticles,
  above the bottom launchers), main line 1.3em in the normal text colour.
- Wording made the same elsewhere: the onboarding hint says "Tab shows the cursor"
  (`panels/controls-hint/panel.ts`) and the Controls Guide note says "Tab shows the cursor
  without leaving the game" (`apps/web/src/controls-guide/bindings.ts`, one string).

## Checked

- `packages/ui` browser tests: the updated lock-hint test, a new test for the longer first
  three showings, position and size, and a new test for the Esc tip. 63 tests pass in the
  touched files.
- In the page at 1440x900 and 1280x720 with Dig and Build both open: the hint sits clear of
  the compass, both reticle labels and the bottom launcher dock.

## Notes

- The Esc tip is a heuristic. A programmatic unlock that follows no key press (none known
  today) would also trigger it, once.

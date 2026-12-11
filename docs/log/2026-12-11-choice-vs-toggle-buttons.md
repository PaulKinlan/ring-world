# 2026-12-11: single-choice and on/off buttons look different (#4828)

Tool: Claude Code (Fable 5.2), thread "Fix the playtest feedback issues".

## What changed

Single-choice sets and independent on/off buttons were all the same pill with `aria-pressed`,
told apart only by fill colour after clicking, and the colour differed between HUD (amber for
Walk, blue for Craft/Dig/Build) and Options (amber for both).

- `packages/ui/src/style.ts`: two marks drawn before the label. `data-aw-kind="choice"`: a
  radio ring, filled when selected. `data-aw-kind="toggle"`: a switch, knob left when off and
  right when on. Options chips and the Sound / Captions pills get them from attributes they
  already had (`data-opt-toggle`, `.aw-cap-toggle`, `.aw-cap-mute`), so those panels did
  not change. Forced-colours rules added inside the existing block.
- Marked as choice: Walk / Fly and the fly speed presets (`panels/mode/panel.ts`), Craft tier,
  autopilot quick modes and the Tools dock (`apps/web/src/skeleton/bare-launchers.ts`).
  Marked as toggle: Craft and Autopilot launchers.
- One colour rule: the HUD launcher buttons' pressed state is now the same amber as everything
  else (it was blue).
- Tools are one at a time: opening Dig puts Build away and the other way round
  (`closeOtherDockTools`). Proposed decision `docs/decisions/2026-12-11-tools-one-at-a-time.md`,
  put to Paul as a card.

## Checked

- New test in `packages/ui/src/mount.browser.test.ts` (radio mark round and filled only when
  selected; switch mark wide and different on/off; plain buttons get none). 26 pass.
- `apps/web/src/skeleton/bare-launchers.test.ts`: Build closes Dig and Dig closes Build. 7 pass.
- In the page at 1440x900: HUD and the Options drawer (screenshot in the thread).

## Left for later

- Proper `radiogroup` / `radio` roles and arrow keys for the choice sets: #4843.
- Joined "segmented" outlines: the rows wrap and use flex gaps, so segments would break
  across lines; the radio mark carries the meaning instead.
- Other panels with radio-like `aria-pressed` sets (about 30 panels use the attribute) can
  opt in with `data-aw-kind` as they are touched.

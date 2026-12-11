# 2026-12-11: Dig reticle states differ by shape, not only colour (#4830)

Tool: Claude Code (Fable 5.2), thread "Fix the playtest feedback issues".

## What changed (`apps/web/src/digging/boot.ts`, CSS and one label)

The reticle was a 24 px ring whose three states differed only by colour (cyan, dashed grey,
amber), which is hard to tell apart on a bright sky or pale ground.

- Can dig: a larger (34 px) solid cyan ring with a filled centre, with a short scale-in when
  it switches on.
- Can't reach: the small dashed ring, struck through with a diagonal line, no centre dot.
- Bedrock: an amber square with a bar across it, no centre dot.
- Miss label shortened to "Too far · aim at ground within 16 m" (`DIG_MISS_LABEL`); the
  distance is shown only on a hit, as before. Label text is slightly larger (12.5 px).
- Reduced motion turns the scale-in off; forced colours use system colours for ring, bar and dot.

## Checked

- `pnpm vitest run src/digging`: 17 tests pass, with a new block in `digging.browser.test.ts`
  that compares the computed shape of the three states (size, border style, radius, bar, dot).
- Looked at the three states over a sky-to-sand backdrop in the page (screenshot attached to
  the thread).

## Left out

- The optional "nope" sound on a missed dig attempt.

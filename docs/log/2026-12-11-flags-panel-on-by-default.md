# 2026-12-11: Flags panel on by default, with true on/off state

- Tool: Claude Code (Fable 5.2), project thread "Turn on ready feature flags by default".
- Asked for by Paul (project chat, 15:51 UTC): an easy way to try flags, and as many
  finished flags on by default as possible. Decision
  `2026-12-11-flags-on-as-much-as-possible`. Refs #4853.

## What changed

- `flag-hub` is `defaultEnabled`: the **Flags** button (and `Shift+F`) is on every page.
  `?flags=no-flag-hub` hides it. Its code still loads lazily after the workers start.
- The panel now shows what is really on. Before, it read only the link's `?flags=`, so the
  56 defaults showed as "Off" (for example Audio Ambience), and clicking a default to
  switch it off did nothing: the name left the link and the default switched it back on.
  `apps/web/src/flag-hub/effective.ts` works the state out the way the skeleton does.
- Switching a default off writes `no-<flag>`. Links name only differences from the
  defaults: `?flags=fauna` instead of 28 names. Bundles add their flags and leave every
  default on (before, a bundle link silently relied on that).
- The panel lists all flags: the 74 render passes that have no page file were missing.
  Their names come from `PASS_METADATA` in `@arcward/render` (a static table; no pass or
  shader is loaded).
- List caps raised from 128/256 to 512 so a long list is never cut (a cut list would now
  be read as "switched off").

## Checked

- Unit tests: `effective.test.ts` (new), `catalog.test.ts` updated for the new default and
  the fuller list.
- In headless Chromium on the dev server (no GPU needed for the panel): bare link shows
  "Flags (60)", 252 chips, 61 on; Audio Ambience shows on; clicking Fauna reloads on
  `?flags=fauna,...`; clicking Audio Ambience reloads with `no-audio-ambience` and shows it
  off; the M3 bundle writes only its own eight flags.

## Found

- `traversal-feel` reaches the workers on a bare link although README lists it as off,
  so the panel shows it as on and writes it into links. Left as is; noted for the flag
  review in this thread.

## Left

- Render-only passes show a plain description ("Render pass <id>"); the README table has
  better ones, generated at test time only.

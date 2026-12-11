# 2026-12-11: web-seed-carrying (#4942, idea G6 seed carrying)

Tool: Claude Code (Fable 5.2), thread "Build seed carrying". Task file
`docs/tasks/web-seed-carrying.md`, design `docs/design/56-seed-carrying.md`.

## What was built

`?flags=seed-carrying` (off by default) adds a "Seeds" panel with the play controls at the
top right. Code in `apps/web/src/seed-carrying/`:

- `model.ts`: `SeedCarryingModel` wraps the sim's `RingSeedLog` for one ring and keeps it in
  `localStorage` under `arcward.seed-carrying.v1:<ring key>` (registered in `SAVE_SPECS`,
  so it travels in the world file). It works out the prompts: a gather prompt only beside a
  full-grown tree with room in the pouch, a "Plant here" button only for a seed that would
  really be accepted here (it tries the planting on a scratch copy first), and otherwise a
  one-line reason.
- `panel.ts`: the panel. Gather button, seed pouch, a list of the player's groves (kind,
  distance, stage, age, how it is doing and what holds it back, "Show the way", "Remove"),
  and a "Show groves as they will be" choice (now, in a week, a month, a season).
- `boot.ts`: joins the two to the app once a second. Grove age always comes from
  `ringTimeS(spec, Date.now())` (design 61), never from the game clock, so pausing, speeding
  or jumping the Time panel does not age a grove.
- Flag file `apps/web/src/flags/web-seed-carrying.ts`.

## Where it differs from the task file

- "Using the time controls to age a grove": the time controls must not age a grove (ring
  time is real time). The panel has its own look-ahead choice instead, which only changes
  what the list shows.
- "The seed messages": there are none yet. The page runs `RingSeedLog` itself, the same
  class the sim will run, so nothing changes for the player when a core message is added.
- Planting is local to the browser. Nothing is sent to a shared world (design 40, #4859).
- The trees of a planted grove and its patch on the arch are not drawn on the page yet. The
  render worker generates plant tiles and holds the overview, and it has no way to learn the
  player's plantings. That needs a small core message, so it is two follow-up tasks:
  `contract-planted-groves` and `render-planted-groves-world`. Until they land the panel is
  the only place a grove shows in the game; the workbench page
  (`packages/worldgen/workbench/groves.html`) shows what the grove will look like.

## Checked

- `model.test.ts` (7 tests): prompts only with a valid target (no tree, a tree, full pouch,
  water, too close, daily limit), saving and loading, look-ahead.
- `boot.browser.test.ts` (5 tests, Chromium): the panel against a fake app; gather, plant,
  remove, show the way, reload keeps the groves; hidden parts are really not displayed.
- The real page in headless Chromium (`pnpm dev`, software WebGPU, `q=low`), on the default
  amber-hollow ring: opened the page beside a Sunburst crown, gathered, opened it again 50 m
  along, planted, looked a
  season ahead, reloaded and found the grove still listed. Panel screenshots:
  - [gather prompt](2026-12-11-web-seed-carrying/page-1-gather-prompt.png)
  - [gathered](2026-12-11-web-seed-carrying/page-2-gathered.png)
  - [plant prompt](2026-12-11-web-seed-carrying/page-3-plant-prompt.png)
  - [planted](2026-12-11-web-seed-carrying/page-4-planted.png)
  - [the grove a season on](2026-12-11-web-seed-carrying/page-5-grove-in-a-season.png)
  The pictures are of the panel only: a headless page crashes when the 3D canvas is
  captured. Pictures of a grown grove in the world are in
  `docs/log/2026-12-11-worldgen-planted-groves/`.
- Try it: `/r/amber-hollow/basne-gen/-14.277,435.747?flags=seed-carrying` starts beside a
  tree.

## Found

- With the panel open on a 1280 by 720 window, its lower edge runs under the first-visit
  privacy notice until that is dismissed. Same family as #5006 (panels need a home in the
  Tools dock).
- Not seen on a real GPU or a phone.

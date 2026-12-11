# 2026-12-11: web-follow-migration (#4948, idea G8 Follow the migration)

Claude Code (Fable 5.2), thread "Build follow the migration".

## What was built

`?flags=follow-migration`, off by default. Code in `apps/web/src/follow-migration/`, flag file
`apps/web/src/flags/web-follow-migration.ts`, loaded by dynamic import.

- A small card at the top centre. "Follow a migration" looks for the herds travelling this
  ring year near the player and lists them with how far away each is, how many stages are
  left and when the next one is. "Join" follows one. One journey at a time.
- While following, the card names the journey, says how far and which way the herd is
  ("3.4 km ahead", "You are with the herd"), and shows the stage under way or next. "All N
  stages" unfolds the full list, each with its window and whether you were there, and the
  "Leave the herd" button.
- With `ring-real-time` on, each window is shown as local clock time ("18:40 to 20:10",
  with the weekday when it is not today). Without it the clock can be moved, so windows are
  shown only as "in 2 h 5 min".
- Two labels float over the world: "Herd · 3.4 km" where the herd is and "Next: ..." at the
  next stage. A far herd's label rises up the arch, because that is where that part of the
  ring is drawn. They hide when the place is behind the camera or off the screen, and while
  the herd is within 250 m of the stage only the herd's label shows.
- Being with the herd inside a stage's window writes a pinned journal page (through the
  journal's own document event) and says so on the card.
- When the journey ends the card becomes a last page: "You were there for 3 of 5 stages",
  with "Save a postcard" when the page has postcards, and "Done".
- The joined journey and past journeys are kept per ring in `localStorage`
  (`arcward.follow-migration.v1:<ring>`, registered in the save registry, so it travels in a
  world file).

## Decisions made while building

- **Its own card, not a page inside the journal.** The task says "the journal offers the
  season's journeys". The journal panel lives in `packages/ui`, outside this task's files, and
  has no entry kind for journeys yet (#5115). The card follows the first-lap card instead.
- **A screen marker, not a light on the arch.** The task title says "the herd on the arch".
  A light drawn by the renderer needs a render pass input, which is outside this task. The
  label is placed by projecting the herd's place with the camera maths the scale guide uses,
  so for a far herd it sits on the arch.
- **Finding herds only when asked.** It costs 100 to 600 ms, so it runs in idle time after the
  button is pressed. A journey already joined is read from storage and costs nothing on load.
- **The offer goes stale** at the end of the ring year, an hour after finding nothing, or once
  the player is 25 km from where it was made.
- **Ring time.** The model takes the view's `ringNowS` when the ring keeps real time, so
  previewing a time of day in the Time panel neither counts a stage nor moves the herd.
- **+u is on the right.** My first tests assumed it was on the left. The render camera and the
  scale guide's `projectLocalDir` say right; the tests were wrong and were corrected.

## Tried in a browser

Local dev server, Chromium with software WebGPU, 1280x720, `?q=low`.

- With `follow-migration,ring-real-time`: herds were offered on 5 of 7 ring names tried
  (`blue-shelf`, `green-vale`, `long-meadow`, `iron-reach`, `salt-march`; none near the landing
  place on `amber-hollow` and `quiet-harbor`). Windows read as local time, for example
  "The gathering at the Tuno Hollow: Sat 03:07 to 06:31, in 5 h 34 min".
- On `long-meadow` with a free clock, using the sim's time and teleport messages: joined the
  first herd (two stages already missed), stood 900 m from the summer grounds 25 minutes
  early, then at the summer grounds and at the gathering inside their windows, then the
  winter refuge. Each stage counted once, the journal count went up each time, and the last
  page read "You were there for 3 of 5 stages".

Screenshots (the world itself is black: this container cannot screenshot the WebGPU canvas):

- `2026-12-11-web-follow-migration/1-approaching-the-summer-grounds.png`
- `2026-12-11-web-follow-migration/2-at-the-summer-grounds.png` (stage 3)
- `2026-12-11-web-follow-migration/3-at-the-gathering.png` (stage 4)

Not seen: the markers over a drawn world on a real GPU, and a phone.

## Things noticed

- **A journey is short.** A ring's year is 8 to 32 real hours on the preset rings, so a
  journey lasts an evening to a day and a half and its stages are 45 minutes to 2.5 hours
  each. Design 58 imagined "over days" (choice FM1). A card goes to Paul.
- Both herds on a ring often get the same title ("Around Stillwater pans"), because their
  stages are in one province. The second is called "(second herd)".
- Once, when the script pressed the button a few seconds after load, the herds offered were
  7,800 km from where the player ended up: the offer was made before the game had finished
  placing the player. Not seen again in four repeats. The offer now goes stale when the
  player is far from where it was made, which covers it.
- On a wide screen the card sits beside the first-lap card; on a narrow one, below it.

## Checks

Tests first (`format.test.ts`, `model.test.ts`, `marker.test.ts`, then `ui.browser.test.ts`):
23 node tests and 6 browser tests in `apps/web/src/follow-migration`. The full check result is
in the PR.

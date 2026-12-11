# 2026-12-11: web-vista-hunts (#4945)

Tool: Claude Code (Fable 5.2), Paul's Claude project, thread "Build vista hunts".

Task: `docs/tasks/web-vista-hunts.md` (idea G7, design 57). Flag-only: `?flags=vista-hunts`,
off by default, and nothing loads on the bare page (the flag file imports the code lazily).

## What I did

- `apps/web/src/flags/web-vista-hunts.ts` registers `vista-hunts`.
- `apps/web/src/vista-hunts/`:
  - `model.ts` (pure): the book of solved hunts per ring (`arcward.vista-hunts.v1.<ringKey>` in
    localStorage), which hunts are open (today and the six days before, choice VH2), the gentle
    hints, `judgeVistaPhoto`, and `VistaClockGuard`.
  - `boot.ts`: `createVistaHunts` (the controller, with the page's parts passed in so it is
    tested in Node) and `attachVistaHunts` (the page wiring).
  - `ui.ts`: the card. `stamp.ts`: the round "vista of the day" stamp, Canvas 2D.
- The card shows the day's clue, a "Plainer clue" button (the second clue is hidden until
  asked for, per hunt), a hint line, "Take the hunt photo", and "Last week": the seven open
  hunts, today first, each open or solved; picking one makes it the hunt the photo is judged
  against.
- The hint line follows the camera while photo mode is open ("Right place, wrong time.",
  "Right time, wrong place.", "Right place, right time. Turn the camera to the arch.", "The land
  is in the way. Find a clear view close by."). Outside photo mode it updates when the photo is
  taken.
- A photo that solves the hunt: the book is saved first, then the frame is captured from the
  render worker, stamped, captioned with the ring address like any postcard, and downloaded as
  `arcward-vista-<ring>-<date>.png`; a pinned `postcard` journal entry tagged `vista` is logged
  where the camera stands (through the journal's own action event, so nothing happens unless the
  field journal is on).
- The open hunts are worked out one per idle callback, today's first (each is 13 to 180 ms on
  the main thread, see `worldgen-vista-hunt`), so no frame waits for all seven.

## The two rules the task names

- **A solved hunt cannot be solved twice.** The book is keyed by the hunt's date and written
  before anything else happens; a second photo answers "Already solved", with no second postcard
  or journal entry, also after a reload.
- **Time-scrubbed photo mode previews do not count.** Photo mode's scrubber really moves the
  sim clock, so there is no separate "preview" state to read. `VistaClockGuard` watches the view
  readings instead: if game time advances by more than double the wall clock plus two seconds
  between readings, or goes backwards, the clock was moved by hand (scrub, timelapse, an eclipse
  jump). A photo counts only if the clock has run by itself since before the current window
  opened. A window that was scrubbed into is a preview ("A good preview, but the clock was moved
  to get here. Let the hour come round by itself."); the next time the window comes round, it
  counts. A page that starts inside the window is treated the same way, so a link with `?t=`
  is not a shortcut. Moving the clock to just before the window and waiting is allowed.

## Things that are not as the task file says

- **No capture hook in photo mode.** `photo-mode` exposes its state on the document but no
  "photo taken" event, and its files are not this task's. The card has its own "Take the hunt
  photo" button, which works with photo mode open or closed. A hook from photo mode's own
  "Save Postcard PNG" would be a small follow-up in that folder.
- **The journal has no hunt entry kind** (the same gap as #4964 for laps). A solved hunt is a
  pinned `postcard` entry tagged `vista`.
- **Save registry.** The new localStorage prefix needed one entry in
  `apps/web/src/save-registry/stores.ts` (`progress` / `vista-hunts`, per ring), as that folder's
  README asks of any feature that saves.

## Checked

- Node: `model.test.ts` (11) and `boot.test.ts` (4), using the real generator, check and light.
  Browser: `ui.browser.test.ts` (3): the card, the plainer clue hidden until asked, the week
  list, clean view hiding the card, and the stamp drawing only in its corner.
- Save registry and flag catalog tests pass with the new flag and key.
- **A hunt solved on a running page.** `pnpm dev` in the cloud container, Chromium with WebGPU
  on the software GPU, `/r/tavu-mirel/gis-bul/92.014,-62.009?t=0.939&look=0,20.1&class=small&q=low&flags=vista-hunts`
  (the generator's solution for 2026-12-11 on that ring, four seconds before the window opens):
  - Card: "Vista hunt · today", "The arch burns over a peak somewhere in Blue shelf country, in
    the dead of night.", seven rows under "Last week".
  - Photo before the window: "Right place, wrong time." Seven seconds later, with the clock
    having run into the window: "That is the one. Your postcard is stamped.", button "Solved".
  - Downloaded `arcward-vista-tavu-mirel-2026-12-11.png`:
    `docs/log/2026-12-11-web-vista-hunts/postcard-2026-12-11-solved.png`. The stamp and caption
    are right. The picture itself is black: it is the dead of night on the lowest graphics
    level on a software GPU, and I could not tell from here how much of the arch a real GPU
    would show. Worth a look on a real machine before this is on by default.
  - The hunt for 2026-12-10 ("The last light leaves a peak…, at dusk"), picked from "Last
    week", solved the same way a day late.
- Not done: the Cloudflare preview URL. The container cannot reach a preview through the
  browser's GPU path any better than the local server, and the local run is the same build.

## Found on the way

- In this container the page crashed about two and a half minutes after each frame capture
  (Playwright "Target crashed", the kernel reporting out of memory). It stays up for over a
  minute with no capture, and photo mode's own "Save Postcard PNG" did not produce a download
  within 30 s here either. I could not separate the software GPU from the capture path in the
  time I had, so this is a note, not an issue: if anyone sees a tab die after a postcard on a
  real GPU, start with `createWorkerFrameCapture`.
- On `tavu-mirel` (small) all seven open hunts were 220 to 460 km from the landing ground:
  nothing notable lies within 3 km of the ring's origin there, so every template fell back to
  sector landmarks. Hunts are measured from the ring's origin, not from where the player is.
  Design 57 expects some long hunts, but a week of only long ones is not the intent; measuring
  from the player's last known position, or widening the near search until it finds something,
  is the fix, in `packages/worldgen/src/vista-hunts/hunt.ts`.

## Left unfinished

- The card's place on screen. The HUD is crowded on every edge; the card sits bottom left, is
  capped at 64% of the height, and starts as a one-line pill under 900 px wide. It has not been
  through the HUD layout work (#4827 and after).
- No `needs-gpu-check` item: nothing here draws in the world.

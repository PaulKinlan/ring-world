# 2026-12-11: web-arch-telescope (#4932, idea G4, design 54)

Tool: Claude Code (Fable 5.2), project thread "Build the arch telescope".

## What was built

`apps/web/src/arch-telescope` and the flag file `apps/web/src/flags/web-arch-telescope.ts`
(`?flags=arch-telescope`, off by default).

- `model.ts`: the sums, no DOM. Where the look meets the ring (`telescopeSighting`), how much
  ground the eyepiece spans, the readout, the pin and whether travel may be offered.
- `boot.ts`: key, wheel, pinch, the frame loop, pin and go.
- `ui.ts`: the button and the readout, text only.
- `render-bridge.ts`: carries aim, zoom and the far-ground patch to `ArchTelescopePass` in the
  render worker over a private MessagePort. The lazy bridge loader finds it by name.

## Decisions made while building

- **Key.** The full stop (`.`). Every letter and every Alt+Shift letter already belongs to
  another flag; the bare full stop was free (thermal radar uses Alt+Shift+full stop).
- **Aim.** The telescope looks where the camera looks. The line of sight meets the ring with
  quick jump's `intersectArchCylinder`, the page's existing arch position sum, so a place
  seen and a place jumped to are the same place. The arch lens (`arch-lens/model.ts`) works
  on named targets, not a free aim; its distance formatting is reused.
- **Travel.** The rules are quick jump's and nothing else: quick jump must be switched on for
  the page, the place must be on the ring, and `planQuickJumpLanding` must give a finite
  arrival inside the ring. With quick jump off the readout says "Travel is not unlocked here.
  Pin it and walk." The telescope never unlocks travel (design 54).
- **Pin.** An ordinary waypoint pin in the waypoints store (`arcward.waypoints.v1:`), so no new
  browser storage and no new line in the save registry. The pin's height comes from
  `heightAt`, the ground itself.
- **Time.** The readout's local time and the cloud in the patch use `ringTimeS` when the ring
  keeps real time, and the sim's clock otherwise (there is no other clock then).
- **Where the controls sit.** First try was the bottom centre of the screen; at 640 by 360
  that covered the speed slider. They now sit with the play controls on the right, as signal
  fires does.
- **Patch on the main thread.** See "Not done".

## Tests

- `model.test.ts` (Node): open sky gives no place; straight up is half way round; zoom limits;
  the readout; travel refused with no place and with quick jump off; and the task's named
  test: ten looks up the arch, each pinned and jumped to, and the ground at the arrival point
  (`heightAt`) lies within the four patch texels round it (slack: half their spread plus
  0.5 m). All ten pass.
- `render-bridge.test.ts` (Node): aim, zoom and patch reach the pass; the same patch object
  is kept between aims; lowering closes the pass; a patch of another ring is not drawn;
  malformed input is refused; the lazy loader maps the port message to this bridge.
- `boot.browser.test.ts` (Chromium): key raises, Escape lowers; not while typing; open sky
  disables Pin; the patch is sent once per block; the wheel zooms and does not reach the
  page; Pin saves a waypoint; Go there is hidden without quick jump and teleports with it.

## Pin-and-go walk-through

Dev server in a cloud container (software GPU), Chromium 640 by 360,
`/r/amber-hollow?flags=arch-telescope,quick-jump&q=low`, first frame after 7.4 s.

1. Start: button reads "Telescope (.)". Standing at tile 34089392, u -2,688,000 m, h 46.2 m.
2. Look set to straight along the ring, 0.8 rad up. Press `.`: button reads "Lower telescope
   (Esc)". Readout: "Stillwater pans province, sector balas-ge", "Nearest: Lasu Falhes
   Lookout, 135 m from centre", "555.86 Mm round the ring, spinward", "15:14 there (day)",
   zoom 12 times, "You can go there with quick jump."
3. Six wheel notches: zoom reads 46 times. Same place.
4. Pin this place: status "Pinned: Near Lasu Falhes Lookout. It is your waypoint now." The
   waypoints store holds one pin at tile 8667376, s 56.5, u -2,688,000, h 82.73 m.
5. Go there: now at tile 8667376, s 56.5, u -2,688,000, h 162.7 m, flying, looking slightly
   down. That is the pin's ground (82.7 m) plus quick jump's 80 m arrival height. The
   telescope is lowered and the status reads "Arrived where the telescope was pointing."

No page errors. (The only console errors were the local collector's missing database tables,
because the server was started with bare `vite` and not `pnpm dev`; they appear without the
flag too.)

## Not done, and why

- **Not seen.** The canvas cannot be captured in a cloud container, so the eyepiece in the
  running game has not been looked at: only the workbench page of #4931 has. The walk-through
  above proves the controls, the readout, the pin and the jump, not the picture.
- **Not checked on a preview URL.** The check above ran on the dev server. The preview build
  of the pull request serves the same page; the try link is in the pull request.
- **Patch on the main thread** (#5147). 5 to 10 ms for a cold block of ground, 0.2 ms for the
  next along a gaze. The page has no handle on the worldgen job pool. To fix before the flag
  goes on by default.
- **Pinch** is written (two touch points scale the zoom) but only the wheel and the buttons
  were exercised; no touch device here.
- The waypoints drawer, when open, does not learn of a pin made by the telescope until it
  next loads its pins.

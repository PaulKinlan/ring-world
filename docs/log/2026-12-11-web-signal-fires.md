# 2026-12-11: web-signal-fires (#4926)

Tool: Claude Code (Fable 5.2), thread "Build signal fires on the arch".

## What changed

Idea G2, design `docs/design/52-signal-fires-on-the-arch.md`, task
`docs/tasks/web-signal-fires.md`. With `?flags=signal-fires` (off by default) the player can
light a fire where they stand, feed it, and see their fires in a list and on the arch.

New folder `apps/web/src/signal-fires`:

- `model.ts`: `SignalFiresModel` wraps the sim's `RingFireLog` for one ring, with the real
  clock passed in. Saves to localStorage under `arcward.signal-fires.v1:<ringKey>`; a bad or
  foreign save is ignored. Gives the panel rows (distance, time left) and the renderer its
  near and far lists. Refusals come back as sentences ("You already have three fires
  burning...").
- `panel.ts`: a small "Fires" panel with the other play controls (top right). One button:
  "Light a fire", or "Feed the fire" when you stand at one. Each other fire has "Show the
  way", which sets the waypoint. Text only, no innerHTML, hidden in clean view, forced-colours
  focus ring.
- `render-bridge.ts`: sends the lists to the render worker over a MessagePort
  (`__arcwardSignalFiresPort`), checks every number on arrival, and holds back fires that
  belong to another ring.
- `boot.ts`: joins the three; refreshes once a second.

Outside the folder: `flags/web-signal-fires.ts` (+ test) registers the flag,
`save-registry/stores.ts` gets one entry (kind `world`, so fires go into a world file), and
the README flags table is regenerated.

## Security rule (design 40)

Nothing here writes to a shared world. Fires live in this browser only and `author` is the
fixed label `local`; it is never read as an identity. Other players' fires are #4927 and wait
for #4859.

## Checks

- 23 tests: model 9 (limit refused with a reason, 50 m spacing, feeding, burn-out, fires
  survive a reload, bad saves), bridge 6, flag 2, browser 6 (panel, light, feed, waypoint).
- Local game, Chromium with software WebGPU, 1440x900,
  `/r/amber-hollow?flags=signal-fires&q=low`: panel mounts in the top-right column under the
  other panels with no overlap; "Light a fire" gives "Fire lit. It burns for 12 hours." and
  the row "Fire 1 · here · 11 h 59 min left"; the fire is still there after a reload; no
  console errors and `pnpm logs errors` is empty. Picture:
  `2026-12-11-web-signal-fires/panel-one-fire.png`.

## Not done here: pictures of the fire in the game

The task asks for screenshots of a near fire and of two fires on the arch. The cloud
container cannot capture the game canvas (software GPU; the page crashes), so the pictures
of the fire itself are the workbench ones in `2026-12-11-render-signal-fires/`
(`near-night.jpg`, `arch-night-3.jpg`). The pull request carries `needs-gpu-check`: someone
with a real GPU should light two fires a few hundred kilometres apart at night and look up.

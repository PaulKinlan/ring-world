# Fly along the arch (`web-arch-flight`)

Tool: Claude Code. Design: `docs/design/80-fly-along-the-arch.md`.

## What was done

- `apps/web/src/arch-flight`: the path (`path.ts`), aim and landing (`aim.ts`), words on the page (`ui.ts`) and the controller (`boot.ts`), behind `?flags=arch-flight`, off by default.
- No change to the sim, the renderer or `packages/core`: `followPath` already did what was needed.

## What was measured

All in a cloud container with a software GPU. No real GPU has seen this.

- Live flight on `/r/amber-hollow?class=small&q=low`: hold E, 23 s to the ground, look back, controls returned, standing in walk mode 12.7 m up at Blue shelf, 21,543 km away.
- Repeated on the final code with day at both ends: landed in walk mode at Blue shelf, looked back, gold ring over the start, page furniture hidden until 3.5 s after landing.
- Highest turn rate and clearances are held by tests on every ring class and every cylinder preset.
- Terrain on the way down (selection at 1080p, high quality, `small` ring): 1,071 new tiles, 1.3 s of generation in total, no backlog with three workers. Measured in Node with the real selection and generation code.
- Landing plan: up to 56 ms with cold caches, once, at take-off. 12 of 12 spread-out aims landed on foot on a ring that is mostly sea.

## What was learned

- On the software GPU a frame takes 1 to 2 s, so screenshots of a live flight show terrain that has not arrived. Mid-flight pictures were taken by placing the camera at a moment of the path and waiting.
- Half the ring is in darkness. Looking back from day can show a dark start, which is why the start gets a gold ring.

- A teleport ends a `followPath` without `pathDone`. The independent review found that a jump elsewhere in mid-flight left the page hidden and let Escape pull the player back. The page now checks each 100 ms that the player is still on the path (`isOnPath`) and lets go if not.

## Earned, and on by default

- Paul chose "Turn it on, but it must be earned". Three landmarks stood at, on any ring (`earn.ts`), read from the survey atlas. The sim records them under the new flag `atlas-reach`.
- Run in the game with default flags: the line on looking up, a walk of 135 m to the first landmark, jumps to two more, the flight offered, and still offered after a reload.
- Measured in Node in the container: walking, the lookup takes 0 to 12 ms every 350 m after the first (13 to 154 ms, once, at start). At 200 km a tick near the ground it took 20 to 70 ms, so it is now skipped above 240 m/s.
- The page hides everything else while the ring's name shows, so the line waits for it.

## Left unfinished

- A look on a real GPU.

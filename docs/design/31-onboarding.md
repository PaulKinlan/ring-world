# 31. Onboarding: the first five minutes

Status: **proposal for Paul to edit.** Choices O1 to O3 are open.

The vision (00) says the first thing the game must deliver is the feeling of scale.
So onboarding is mostly about getting a new player to look up, quickly, with nothing
in the way.

## Two ways in

| Arrival | What happens |
| --- | --- |
| **Fresh start** (the home page, "New world") | The first-light sequence below |
| **A shared link** (`/r/...`) | Straight to the place in the link, with the view and time it carries. A one-line hint for controls; no sequence |

Both need no account and no install.

## Before the first frame

1. **Check WebGPU at once.** If it is missing, say so clearly and say which browsers
   work (04, 14). No half-working fallback.
2. **Pick quality automatically** from the adapter and a two-second test, adjustable
   later.
3. **Draw the sky first.** The sky layer needs no terrain (24), so the arch and star
   appear within a second or two while the ground generates.
4. **Audio starts on the first click or key** (25); the start screen's button is that
   gesture.

## First light (fresh start)

1. The player stands on open, high ground chosen by the generator for its view (a
   top-ranked vista, 20), at a time chosen so that **a shadow edge or a dawn passes
   within the first minutes** (02). The first thing that happens is the sky doing
   something no planet does.
2. One prompt: look up. The survey tool is already in hand; pointing at the arch shows
   the first readout: "Far side of the ring: 300,000,000 km" (numbers from the ring).
3. A nearby discovery is in sight (20's density rule). Walking to it teaches movement.
   Reaching it opens the atlas.
4. From then on hints appear only when a new verb becomes available (glider, photo,
   first station), and each can be dismissed for good.

No text walls, no menus before play, no forced tutorial area.

## Returning players

Continue where you left off. The journal says what you last discovered and where your
waypoints are (30).

## The telemetry notice

The first start shows one short, plain notice about telemetry with the choice to turn
it off (32). It does not block play.

## Measuring onboarding

`obs` events (no personal data, 32): time to first frame, time to first survey,
time to first discovery, and where people stop. These tell us whether the first five
minutes work.

## Open choices

**O1. Opening for a fresh start.**
- (a) **Straight onto the ground at a chosen viewpoint and time.** *Recommended:*
  cheap, and the sky does the work.
- (b) A short descent from the rim or from orbit: spectacular, but a cinematic to build
  and a delay before play.

**O2. Which ring does a new player start on?** This is D1, to be chosen by eye in the
step 3 prototype. Onboarding works for any class.

**O3. Shared links: show the first-light hints to someone who has never played?**
Recommended: yes, the movement and survey hints only, skipping the scripted parts.

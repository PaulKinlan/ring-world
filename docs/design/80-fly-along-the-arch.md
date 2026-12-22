# 80. Fly along the arch

Status: **built behind `?flags=arch-flight`, off by default; not yet seen on a real GPU.** Paul asked on 2026-12-22 for experiences that make Arcward "incredibly compelling and delightful" and said he wants all four that were offered. This is one of them: "point at any place overhead and fly there in one unbroken move, then look up to see where you started."

## What the player gets

You look up at the arch. Under the crosshair it says where that is: "Hold · Fly to Blue shelf, 21,543 km away · 08:23 there, day". You hold E and the ground drops away. The land you were standing on becomes a coast, then a ribbon. You cross the inside of the ring, the ribbon turns under you, and the place you pointed at grows into hills. You land on your feet. Then the camera turns and tilts up, and there is a small gold ring on the far side of the sky: "You started there, 21,543 km away." Look at it and hold E again, and you fly back to the exact spot.

It needs no menu and adds nothing to the screen until you look up.

## How it works

- The page works the whole flight out once and hands it to the sim as one `followPath`. The renderer needed no change: it already draws the ring from any height.
- **Height** follows a logarithmic curve, so each doubling of altitude takes the same time. The same 23 seconds feel right on a 20 km cylinder and on a ring a billion kilometres round.
- **Speed along the ring** is proportional to height, so the land always seems to pass at the same rate, and the player rises before moving along.
- **The camera** keeps the destination in the middle of the screen until the last seconds, when it levels off to land.
- **The top** of the arc stays below 0.42 of the radius and below a ring of shadow plates, so the flight never meets the star.
- The climb takes 9 s, the top 2 s, the descent 12 s, and then up to 9 s for the pause and the look back.
- The far arch is only a few pixels wide, so an aim within 4 degrees of it counts. An aim at the sea lands on the nearest shore, if that is too near the aim to tell apart from where the player stands.
- The HUD is hidden from take-off until 3.5 s after the look back.

## Ways out

- Escape or the Skip button lands at once, behind a short fade. During the look back any movement key gives the controls back.
- A player whose system asks for less motion never gets the moving camera: the view fades out and in at the new place, already looking at the start.
- Keyboard, gamepad (hold X) and touch (tap the words) all work. The key follows the player's own survey binding, and a tap still surveys.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| AF1 | Must a place be surveyed or unlocked before you can fly there | No. The unlock rule (`2026-12-08-explore-reward-survey-and-travel`) still holds for fast travel and transit; see `2026-12-22-arch-flight-needs-no-unlock` |
| AF2 | Is the flight offered while riding a craft | No, only on foot or in free flight |
| AF3 | Does a flight count toward a first lap | It counts as `other`, like fast travel (design 53, FL1) |

## Not known yet

- How it looks and feels at full frame rate. It was watched on a software GPU at about one frame a second, where terrain arrives late. The tile count says a real machine keeps up: a landing asks for about 1,070 tiles, about 1.3 s of work for one worker, over 8 seconds.

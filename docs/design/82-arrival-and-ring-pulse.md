# 82. The quiet arrival and the ring pulse

Paul asked on 2026-12-22 for experiences that make the game compelling and delightful, and chose
all four that were offered (decision `2026-12-22-four-kinds-of-delight`). This section covers the
first: the arrival and the ring of light. It follows `2026-12-12-quiet-wonder-discovery-loop`: a
moment in the world, not another panel.

## The quiet arrival

Before this, a new player met the compass, a prompt, a vehicle chooser, a notice and three rows of
buttons at once, and nothing said where they were.

- A link that names only a ring opens on the view alone. The ring's name stands under the horizon
  in large light type, with one line: how far round the ring is and how long a day lasts.
- First Light already opens the ring just before dawn, so the sun comes up behind the name.
- It lasts 6.5 seconds. Any key, click, tap or scroll ends it at once.
- The telemetry notice, alerts and dialogs are never held back.
- It does not appear on a link to a place, a time or a gaze, in clean view, or once the player has
  acted. On a phone it follows the start screen.
- Under reduced motion it appears and leaves without fading.

It is part of `first-light` and so on by default. `?flags=no-first-light` switches it off.

## The ring pulse

Press Shift+O and light leaves you both ways round the ring. It climbs the two sides of the arch,
meets overhead and comes home. It makes the size and the shape of the ring something you watch.

The light runs along the floor at the speed of light, and you see each part when its light has
crossed straight back to you. For a place at angle θ round the ring, that is this fraction of a lap
after it left:

    θ / 2π + sin(θ / 2) / π

So the halves are seen to meet 82% of the way through the trip, and then rush home.

A lap takes light 0.1 s on a small ring and 53 minutes on a great one. The trip is shown at its true
speed when that is between 30 and 60 seconds, and otherwise slowed or sped up to fit. The caption
always says by how much.

| Part | Rule |
| --- | --- |
| Look | A white front, then gold, rose and blue behind it. By day it also takes away some of the haze, so that the gold shows. |
| Clock | Wall time, not ring time: pausing the ring does not stop the light. |
| Cost | One draw call while a pulse is out. Nothing is drawn or uploaded otherwise. |
| Late pass | The page's pulse is kept with its age, so a pass that loads later picks it up part way. |
| Reduced motion | The whole arch brightens and fades once. Nothing travels. |
| Sound | A soft swell, one bell when the halves meet, one when it is home. Obeys mute. |

The flag is `ring-pulse`, on by default (decision `2026-12-24-ring-of-light-is-on`).
`?flags=no-ring-pulse` switches it off.

A button offers the light while the player looks up at the arch. It is not there otherwise, nor
during the arrival, and it never comes back once this browser has sent the light. After that,
Shift+O and the Tools dock send it.

## Choices

| Id | Choice | Default |
| --- | --- | --- |
| AR1 | Is the ring pulse on by default? | Yes (Paul, 2026-12-24). |
| AR2 | Do other players see your pulse? | Not yet. It needs shared worlds and belongs with the moments with friends. |

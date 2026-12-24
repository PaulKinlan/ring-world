# 2026-12-24: the ring of light is on by default

Task `web-ring-pulse`. Signed `[claude]`.

- Paul: "yes - make default" (decision `2026-12-24-ring-of-light-is-on`). The ceiling on default
  flags goes from 75 to 76.
- The button used to stand on the screen until it was used. It now appears only while the player
  looks up at the arch, waits for the arrival to end, gives way to the arch flight's offer, and
  never returns once the light has been sent (`arcward.ring-pulse.v1`, in the save registry).
- From the review of PR 7440: the comment on `SPEED_OF_LIGHT_MPS` gave the wrong unit, and travel to
  another ring in the page did not update `app.openedAddress`.
- Frame cost on a real graphics card is still not measured here.
- The first version set only `defaultEnabled`, which switches on the page half. The render worker
  never got the name, so on a plain link the captions and the sound played and no light was drawn.
  The review of PR 7564 found it; the trial in the game had looked at the button and the captions but
  not at the light. It is now a `core` default, a test fails for any page flag that makes this
  mistake, and the light was seen on the arch on a link with no flags.

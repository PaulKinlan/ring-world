# 2026-12-22: the quiet arrival and the ring pulse

Tasks `web-quiet-arrival`, `render-ring-pulse`, `web-ring-pulse`. Signed `[claude]`.

- Looked at the live game as a new player. The first view is beautiful and crowded, and nothing
  introduces the ring.
- Looked at both features in the running game with a software GPU at 640x360 to 1280x720, and on an
  emulated phone. No frame cost was measured: that needs a real GPU.
- First Light decided whether a link was fresh from `app.address`, which gains the player's place
  five seconds after opening. When first light loaded later than that, there was no dawn. It now
  reads the opened link.
- On a phone the tap on the start screen counted as play, so phones never got the dawn. It no longer
  counts.
- A pulse sent before its render pass had loaded was lost. The bridge now keeps it, with its age.
- By day the light vanished in the haze, because light added to white is still white. It now takes
  some of the haze away first.
- The first version read the opened link from the browser's navigation entry. A page started with
  another location then lost its own view (`instant-class-switch.browser.test.ts` caught it), so the
  app now keeps `openedAddress`.

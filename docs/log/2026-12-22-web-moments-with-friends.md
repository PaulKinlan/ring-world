# Moments with friends (#7428)

[claude feature agent] Paul asked for this on 2026-12-22. First finding: shared worlds are
finished and live. Every wave 46 task is closed; only the exit gate (#5910) is open, and it waits
for Paul's own try on two devices.

## What was in the way

- `/w/` ran on the time in each player's link, so two friends could have two skies.
- The pose packet's rate was 0 Hz for someone standing still, who then faded away.
- Avatars were drawn at eye height, 1.65 m in the air, and the sender never sent a speed, so they
  slid without the walk. Found by looking at two players side by side.
- The `emote` field existed in the packet, and nothing sent or drew it.

## What was built

See `docs/design/79-moments-with-friends.md`. No server change, wire format change, dependency,
stored data or default-on flag.

## What was checked

- Two separate browsers on the local dev server and collector, on `/w/delvor-furraszen`, 7 m
  apart (software GPU, low quality). Both saw the other arrive. A wave from B reached A within
  1.2 s, and A's wave back made both read that they waved to each other. Both counted down
  together and showed "Dawn. You are watching it together." in the same second.
- Avatars placed by hand in the real renderer: the arm goes up, and a light at 400 m is easy to
  see at dusk.
- The other player stands on the ground, also on a slope, and stays drawn while standing still. On
  the software GPU they can take a minute to appear, because a frame takes many seconds there.
- The preview site showed that a `/w/` link carrying a time still opened as a preview of that
  time. `app.ts` now drops it for shared worlds, with a test.
- Review found that `1` and `2`, the first choice of keys, already switch the ring class. The keys
  are now `;` and `Shift+;`, and `shared-moments/keys.browser.test.ts` presses them with the real
  HUD mounted.
- Not checked: a real GPU, two real devices, or a phone.

## Found

- #7429: someone in a craft was sent as on foot. Fixed on `main` by another agent.
- #7430: ring time in shared worlds came from each device's clock. Fixed on `main` by another
  agent. Merged in here.
- #7436: avatars at eye height. Another agent's fix (the receiver lowers walkers) landed first; this
  branch had its own on the sending side, now removed so nobody is lowered twice.
- #7444: a browser test that fails under load.

# 2026-12-11: web-first-lap (#4929), idea G3 First lap

Tool: Claude Code (Fable 5.2), thread "Build the first lap".

## What it does

With `?flags=first-lap` a small card sits under the compass.

- **Before a lap:** how far round this world is and how long that takes by the means that suits
  it (from `estimateLapTimes`), and one button, "Start a lap here". If a cairn is within 12 m
  the lap starts from it; otherwise a lap cairn is set where the player stands (and, when
  `signal-cairns` is on, a real Signal Beacon is placed there through the cairn feature's own
  action event). On worlds too far round even for the ship (`offer` is null: `orbital`,
  `great`) the card says so and offers nothing.
- **During:** a thin ring with the cairn at twelve o'clock and a dot for the player that goes
  clockwise for spinward, the share done, the distance left, the direction and the means, and
  "Abandon lap" (one press, the cairn stays).
- **On return:** "Lap complete", a three-note chime (silent when sound is muted), a pinned
  journal entry through the journal's `log-entry` action, and "Save a postcard" when the
  postcard feature is on the page.
- Progress is kept per ring in `localStorage` (`arcward.first-lap.v1:<ring key>`), written at
  most every five seconds and when the page is hidden, so a reload carries on.

## Files

`apps/web/src/first-lap/`: `model.ts` (the logic, no DOM), `ui.ts`, `format.ts`, `chime.ts`,
`boot.ts` (wiring), `first-lap.test.ts`. Flag file `apps/web/src/flags/web-first-lap.ts`
registers `first-lap`, off by default. `README.md` changed only through `flags:doc`.

It reaches the cairn, journal, glider and postcard features only through the document events
and the key they already answer, so nothing outside the task's files changed and each of them
may be on or off.

## Checked

- `pnpm vitest run src/first-lap`: 7 tests pass. The two the task names (one lap at a time;
  abandoning is one press and leaves the cairn), plus: offered on a cylinder and not on a great
  ring, a whole lap on foot, craft / glider / fly camera / fast travel recorded as what they
  are, a lap carried across a reload with rings kept apart and damaged storage ignored, and the
  wording.
- **A completed lap, local dev server, headless Chromium with WebGPU (software GPU), 1280x720,
  `q=low`.** Cylinder: `/r/island-three?ends=caps&radius=3.2595&width=32&g=1&flags=first-lap,signal-cairns,postcard,field-journal`
  (20.48 km round). Pressed "Start a lap here", switched to the fly camera and went round in
  twelve hops. Start "0.0%, 20.5 km to go"; half way "50%, 10.2 km to go, heading spinward";
  return "Lap complete, First lap of island-three, 20.5 km, spinward". The journal answered
  "Field observation logged" and its count went up by one; the lap was in storage after.
  Screenshots (the card only; this machine cannot screenshot the 3D canvas, so it was made
  transparent for the pictures):
  - start: `docs/log/ui/2026-12-11-web-first-lap/island-three-1-start.png`
  - half way: `docs/log/ui/2026-12-11-web-first-lap/island-three-2-half.png`
  - return: `docs/log/ui/2026-12-11-web-first-lap/island-three-3-return.png`
  - before starting: `docs/log/ui/2026-12-11-web-first-lap/island-three-0-idle.png`
- **Smallest ring class:** `/r/amber-hollow?class=small` with the same flags. That world is
  72,614 km round; the card offered "About 2.0 h by ship, flat out", and the same run gave
  0.0%, 50% with 36,307 km to go, then "Lap complete, First lap of amber-hollow", with the
  journal entry written.
- Placement: the first try, right of centre, was covered by the fly and craft panel. It now
  sits top centre under the compass, where no other panel opens.
- Preview URL and `pnpm check`: see the pull request.

## Not done, with follow-ups

- **Own colour on the arch** (#4981). The cairn render input has no colour and no way for
  another feature to add an item, so the lap cairn is an ordinary beacon when cairns are on and
  has no stone or light when they are off. The HUD ring shows where it is either way.
- **A real `lap` journal kind** (#4964). The entry is a pinned cairn entry tagged
  `arch-crossing`. The journal only writes it if the journal has loaded (it loads when opened,
  travelled with, or with `?flags=field-journal`); the lap is always in first-lap's own record.
- No hotkey: every free letter I tried (L) is taken. Buttons only.
- The lap was checked with the fly camera, as the task says. Nobody has walked one.
- Phones: the card moves up and narrows under 760 px wide; not looked at on a phone.

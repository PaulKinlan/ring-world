# 2026-12-11: render-signal-fires (#4925)

Tool: Claude Code (Fable 5.2), thread "Build signal fires on the arch".

## What changed

Idea G2, design `docs/design/52-signal-fires-on-the-arch.md`, task
`docs/tasks/render-signal-fires.md`. New folder `packages/render/src/signal-fires`:

- `pass.ts`: `SignalFiresPass` behind `?flags=signal-fires`, with `setFires(near, far)`.
  - **Near** (at most four, within 1,200 m): handed to a private instance of the existing
    hearth effect (`ShelterHearthPass`: glow, embers, smoke, vacuum rules, shared light). No
    hearth code is copied.
  - **Far**: one instanced draw of warm points. Each point is placed with the terrain's own
    cylinder maths (`CYLINDER_MATH_WGSL`), so it sits on the arch exactly where the ground it
    stands on is drawn. A point is hidden when something clearly nearer is in the depth buffer.
- `far.ts`: float64 maths. `packFarFiresInto` merges fires that fall in the same pixel as seen
  from the camera into one brighter point before upload; `splitSignalFires` makes the near
  and far lists; `farFireRelPosInto` is the placement the tests check.
- `signal-fires.wgsl`: the far-point shader.
- `workbench.ts` and `workbench/signal-fires.html`: a ring of 3, 200 or 2,000 fires plus four
  close by, night, dawn or noon. Links: `?view=arch|near&n=2000&t=0.02&quality=high&hud=0`.

Outside the task's folder, each one line or one block that a new pass needs:
`frame/passes-lazy.ts` (flag entry; a parity test requires it), `src/index.ts` (exports for
`web-signal-fires`), `workbench/index.html` and `workbench-index.test.ts` (the card and the
count of pages, 34 to 35).

## How it stays cheap

- No fires: no draw, no upload, no render pass, no allocation.
- Far points are stored relative to an anchor (where the camera was when they were packed),
  so float32 holds them even on a great ring. Standing still or walking, the only upload is
  a 32-byte camera block. The points are packed and clustered again only when the fires
  change, the camera has moved 250 m, or the picture size changes.
- Brightness: a point's exposed luminance is fixed whatever the exposure, at most 1.8 times
  scene white for a cluster of four or more (0.9 for one fire). The HDR highlight gain of
  design 42 starts at 2.0 (one stop over white), so fires are never boosted. In daylight they
  drop to 12% of that.

## Checked

- Tests first (watched failing on the missing modules), then built. 27 tests:
  - `far.test.ts` (node): a far fire's direction, fed to the sky's own `intersectRing`, comes
    back at the fire's place round the ring and across it, on an orbital ring and a great
    ring, at four distances; clustering merges two fires 10 m apart a quarter ring away and
    keeps fires a pixel apart separate; 2,000 fires fit the buffer; near and far split.
  - `pass.test.ts` (node, stand-in device): zero fires is zero draws and zero uploads; far
    points are one instanced draw; standing still uploads no points again; at most four near.
  - `pass.browser.test.ts` (Chromium WebGPU): the shader compiles; a far fire puts warm light
    on the arch; a nearer occluder hides it; a near fire draws through the hearth effect;
    4 near + 2,000 far (over 1,000 points after clustering at 720p) run inside ten times the CPU budget.
- Workbench screenshots (Chromium with a software GPU, 1280x720, high quality), in
  `docs/log/2026-12-11-render-signal-fires/`: `arch-night.jpg`, `arch-day.jpg` (2,000 fires),
  `arch-night-3.jpg` (three fires), `near-night.jpg`, `near-day.jpg`.

## Not checked: needs a real GPU

This container has no real GPU, so two things from the task are still open and the pull
request carries `needs-gpu-check`:

- The 0.1 ms hero GPU budget for 4 near and 2,000 far fires (`pnpm bench --gpu-check`). The
  far part is one draw of at most 2,048 quads of a few pixels each; the near part is the
  hearth effect with four instances.
- "Fires on the arch read as warm points, not noise, at 1440p", by eye, with TAA on.

## Left for later

- The near fire is the hearth effect as it is: a soft glow, embers and smoke. It has no
  flame shape and does not light the ground around it. Fine behind the flag; a follow-up
  issue brings it to the visual bar before the flag is on by default.
- Far points are not dimmed by the air between; they are small and warm enough that this
  was left out.

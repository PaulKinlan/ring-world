# M1: Stand on the ring

**The question:** which ring should a new player see first? (Open decision D1 in
`docs/design/06-open-decisions.md`, decision `2026-12-07-first-ring-by-eye`: Paul chooses
by eye, standing on each preset.)

**How to run it:** open a link below in current Chrome. Nothing to install. Locally,
`pnpm dev` and the same paths on the dev server.

**The answer:** waiting for Paul. Record his pick here and in a decision record.

## Stand on each preset

Production (`main`, deployed by Cloudflare Workers Builds). Every link is the same ring
name, `amber-hollow`, forced into each class, in the morning (`t=0.4`). Sizes vary per ring
within each class; the ring panel shows this one's.

| Preset | On the ground | Looking up at the arch | What it is |
| --- | --- | --- | --- |
| Great | [ground](https://arcward.app/r/amber-hollow?class=great&t=0.4) | [arch](https://arcward.app/r/amber-hollow?class=great&t=0.4&look=0,40) | Niven scale (about 1 AU across), star at the centre, shadow squares |
| Orbital | [ground](https://arcward.app/r/amber-hollow?class=orbital&t=0.4) | [arch](https://arcward.app/r/amber-hollow?class=orbital&t=0.4&look=0,40) | Millions of km round, in orbit round its star, which rises and sets |
| Small | [ground](https://arcward.app/r/amber-hollow?class=small&t=0.4) | [arch](https://arcward.app/r/amber-hollow?class=small&t=0.4&look=0,40) | Thousands of km round; orbital or artificial light, chosen per ring |
| Tuned | [ground](https://arcward.app/r/amber-hollow?class=tuned&t=0.4) | [arch](https://arcward.app/r/amber-hollow?class=tuned&t=0.4&look=0,40) | Around 100,000 km radius; orbital or artificial light |
| Bishop | [ground](https://arcward.app/r/amber-hollow?class=bishop&t=0.4) | [arch](https://arcward.app/r/amber-hollow?class=bishop&t=0.4&look=0,40) | Bishop-ring scale, around 1,000 km radius |

Any other name gives a different ring: `/r/<any-name>`, or press **New world**.

**Controls:** click to look, **W A S D** walk, **Shift** run, **Space** jump, **F** flies (Space up, C
down, scroll for speed), **E** surveys what you are looking at, **H** hides the UI. The
ring panel (top left) switches presets; the time panel changes the time and its speed;
**Share** copies a link to exactly where you stand, when, and where you look.

## What M1 does (plan section 1), with evidence

| | Item | State | Evidence |
| --- | --- | --- | --- |
| 1 | `/r/<name>` makes a ring from the name; `?class=` forces a class | Works | Links above; `@arcward/ringspec` golden tests |
| 2 | Walk, run, jump; debug fly camera on a log speed scale | Works | `@arcward/sim` tests; skeleton browser test walks and flies |
| 3 | The arch rises into the sky from the same world function as the ground | Works | The sky gets the worldgen workers' real overview map (PR 258) |
| 4 | Day and night: shadow squares, rising star, artificial light, time speed | Works (since PR 272) | Light from `@arcward/light`; time panel |
| 5 | Switch presets from a small panel | Works | Ring panel, five presets |
| 6 | Copy a link to the same place, time and view | Works | Share copied `/r/amber-hollow/tekos-nus/-4381.066,4837.07?t=0.403&look=0,0&class=great` on the preview |
| 7 | Survey pointer: sector, terrain kind, distance | Works | E on the preview: "Survey (Ground): tekos-nus, Rock, 1.92 m" |
| A | 60 fps on the benchmark scenes, integrated GPU, low quality | **Not met yet** | Render CPU passes; GPU passes over budget (sky 4/4 scenes, atmosphere 3/4, terrain 2/4, #276-#278); whole-frame 60 fps not measured (#267) |
| B | No main-thread block over 50 ms; main thread under 2 ms a frame | **Not met yet** | One 379 ms long frame at start-up on great-noon-walk; `ui.update` p95 8-13 ms (#276-#278) |
| C | Local run writes telemetry to local D1; `pnpm logs` shows it | Built (tasks `collector`, `logs-cli`) | `pnpm dev`, then `pnpm logs` |
| D | Preview deployment reports reach the collector | Built (task `deploy-pipeline`) | D1 `arcward_obs_preview` |
| E | Golden tests pin generator output for `gen=1-dev` | Works | `packages/*/src/**/golden*.test.ts` in `pnpm check` |

## Performance

Real-GPU numbers come from `pnpm bench --gpu-check m1-integration` on Paul's Mac (decision
`2026-12-08-rr4-real-gpu-checks`): the four plan-section-13 scenes on the game page with
everything on, and a ground and an arch screenshot of every preset. Budgets (core
`budgets.ts`): render CPU 3 ms, sky 1.5 ms, terrain 4 ms, atmosphere 1 ms of GPU.

Run by Antigravity on Paul's Mac (Apple, Metal 3, Chrome 159, 1920 x 1080) at commit
`9202f40`, on 2026-12-08. The full histograms are in [results.md](results.md). The figures are p95 in ms, with **bold** marking over budget.

| Metric | Budget | great-noon-walk | great-dusk-climb | orbital-sunset-pan | small-ring-arch |
| --- | ---: | ---: | ---: | ---: | ---: |
| `render.frame` (CPU) | 3.0 | 0.99 | 0.94 | 0.94 | 1.07 |
| `gpu.sky` | 1.5 | **2.49** | **2.76** | **2.31** | **2.34** |
| `gpu.terrain` | 4.0 | **4.18** | **4.22** | 3.91 | 3.84 |
| `gpu.atmosphere` | 1.0 | 0.98 | **2.20** | **1.09** | **1.53** |

- The render worker's CPU time is well inside budget everywhere.
- Every GPU pass is over budget somewhere. The sky is over in every scene. Medians are lower: sky is 1.3-1.8 ms, terrain 1.1-2.5 ms and atmosphere 0.6-0.9 ms.
- The p95 per-pass times add up to 8.5-11.6 ms. That is inside a 16.7 ms frame, but per-pass percentiles don't add up to a whole-frame figure, and nothing measures the frame interval yet (#267). So 60 fps is **not confirmed**.
- On the main thread there was one 379 ms long frame at start-up (great-noon-walk). `ui.update` had a p95 of 8-13 ms.
- The fixes are tracked in #276, #277 and #278, and Antigravity has draft fixes. They count as M1 known issues: M1's question (which ring a player sees first) is answered by eye and doesn't depend on them.

Measured headless in the cloud (software WebGPU, so **not** performance figures): the real
overview reaches the sky in 369 ms on a great ring (16384 x 32 texels) and 136 ms on a
small ring (4096 x 32), against a 300 ms budget for real hardware.

## Screenshots

From the real-GPU check on Paul's Mac (see [results.md](results.md) for notes on each view).
The capture shows the skeleton's hint and status line instead of the game overlay (#275).

| | Ground | Arch |
| --- | --- | --- |
| Great | ![](screenshots/great-ground.png) | ![](screenshots/great-arch.png) |
| Orbital | ![](screenshots/orbital-ground.png) | ![](screenshots/orbital-arch.png) |
| Small | ![](screenshots/small-ground.png) | ![](screenshots/small-arch.png) |
| Tuned | ![](screenshots/tuned-ground.png) | ![](screenshots/tuned-arch.png) |
| Bishop | ![](screenshots/bishop-ground.png) | ![](screenshots/bishop-arch.png) |

Taken by `pnpm bench --gpu-check m1-integration` (`tools/bench/gpu-checks/m1-integration.ts`).

## Known issues

**What you are judging, and what you are not.** M1 shows each ring's scale: how big it is,
how the arch rises, how day and night work. Textures, water, clouds, trees and ground cover
are M1.5. So judge which ring *feels* right to stand on, not how finished it looks.

M1 is about scale and plumbing; the look is M1.5's job (decision
`2026-12-08-visual-quality-bar`, `docs/design/33-visual-target.md`). What a first look will
show:

- **No water surface.** Below sea level the terrain is drawn as teal seabed with relief, so
  oceans look like rough blue hills. Water is M1.5.
- **Flat-looking ground.** One colour per material with simple lighting; no textures, no
  ground cover, no trees (M1.5).
- **The arch is faint in daylight** on small and tuned rings: the atmosphere washes it out.
  On orbital and great rings it is a thin line, as it should be at that scale.
- **Some spawn points face a slope.** On the great preset at `amber-hollow` you start
  facing a rock face that fills the view; turn round.
- **GPU passes are over budget** (sky, atmosphere, terrain) and there is a start-up long frame: see Performance (#276-#278).
- **60 fps is not measured directly.** Nothing records the frame interval (#267); the
  GPU check reports per-pass times against their budgets.
- **Headless benchmarks fail on Linux** (#259); headless numbers are never performance
  figures anyway.

Found and fixed while integrating: terrain drew nothing on the deployed page (#148, PR
258); the game used a fixed overhead star instead of the real light (PR 272).

# M1: Stand on the ring

**The question:** which ring should a new player see first? (Open decision D1 in
`docs/design/06-open-decisions.md`, decision `2026-12-07-first-ring-by-eye`: Paul chooses
by eye, standing on each preset.)

**How to run it:** open a link below in current Chrome. Nothing to install. Locally,
`pnpm dev` and the same paths on the dev server.

**The answer:** the small ring (Paul, 2026-12-08; decision
`docs/decisions/2026-12-08-first-ring-is-small.md`). The home page now starts on a random
small ring.

## Stand on each preset

Production (`main`, deployed by Cloudflare Workers Builds). Every link is the same ring
name, `amber-hollow`, forced into each class, in the morning (`t=0.4`). Sizes vary per ring
within each class; the ring panel shows this one's.

Or launch the [**Interactive 5-Preset Tour (`?tour=1`)**](https://arcward.app/r/amber-hollow?class=great&t=0.4&look=0,40&tour=1)
(or click **Tour** inside the top-left Ring panel) to step **Great → Orbital → Tuned → Small → Bishop**,
toggle **Ground** (`?look=20,-5`) vs **Arch** (`?look=0,40`), and jump between **Morning (`0.4`)**,
**Noon (`0.5`)**, **Dusk (`0.72`)**, and **Night (`0.0`)** in place.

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
| A | 60 fps on the benchmark scenes, integrated GPU, low quality | **Known issue** (decision `2026-12-08-m1-integration-close-with-known-issues`) | Terrain passes; atmosphere over in 4/4 scenes at 1080p (#295); sky and render CPU each just over in one scene; whole-frame 60 fps not measured (#267) |
| B | No main-thread block over 50 ms; main thread under 2 ms a frame | **Known issue** (same decision) | One long frame of 51-58 ms in three scenes; `ui.update` p95 0.7-1.9 ms (#277) |
| C | Local run writes telemetry to local D1; `pnpm logs` shows it | Built (tasks `collector`, `logs-cli`) | `pnpm dev`, then `pnpm logs` |
| D | Preview deployment reports reach the collector | Built (task `deploy-pipeline`) | D1 `arcward_obs_preview` |
| E | Golden tests pin generator output for `gen=1-dev` | Works | `packages/*/src/**/golden*.test.ts` in `pnpm check` |

## Performance

Real-GPU numbers come from `pnpm bench --gpu-check m1-integration` on Paul's Mac (decision
`2026-12-08-rr4-real-gpu-checks`): the four plan-section-13 scenes on the game page with
everything on, and a ground and an arch screenshot of every preset. Budgets (`packages/core/src/budgets.ts`):
render CPU 3 ms, sky 1.5 ms, terrain 4 ms, atmosphere 1 ms of GPU.

Run by Antigravity on Paul's Mac (Apple, Metal 3, Chrome 159, 1920 x 1080) at commit
`4378cf8`, on 2026-12-08: the third run, after PRs 280, 281, 283 and 285. Earlier runs are in
git history. The full histograms are in [results.md](results.md). The figures are p95 in ms, with **bold** marking over budget.

| Metric | Budget | great-noon-walk | great-dusk-climb | orbital-sunset-pan | small-ring-arch |
| --- | ---: | ---: | ---: | ---: | ---: |
| `render.frame` (CPU) | 3.0 | 1.39 | 1.09 | 1.15 | **3.48** |
| `gpu.sky` | 1.5 | 1.02 | 1.44 | **1.58** | 1.50 |
| `gpu.terrain` | 4.0 | 2.08 | 2.66 | 2.77 | 1.95 |
| `gpu.atmosphere` | 1.0 | **1.28** | **1.68** | **1.74** | **1.64** |

- Terrain is now inside budget everywhere (PR 280).
- Atmosphere is over in every scene at 1080p. #295 traces this to the full-screen bandwidth floor on this GPU; it passes at 720p, and M1.5's internal resolution scaling (#157) is the planned fix.
- Sky and the render worker's CPU time are each just over budget in one scene.
- The p95 per-pass times add up to 5.8-8.0 ms, well inside a 16.7 ms frame. But per-pass percentiles don't add up to a whole-frame figure, and nothing measures the frame interval yet (#267), so 60 fps is **not confirmed**.
- On the main thread, three scenes had one long frame each, of 51-58 ms. `ui.update` p95 is 0.7-1.9 ms.
- Paul chose to close M1 integration with these as known issues (decision `2026-12-08-m1-integration-close-with-known-issues`).

Measured headless in the cloud (software WebGPU, so **not** performance figures): the real
overview reaches the sky in 369 ms on a great ring (16384 x 32 texels) and 136 ms on a
small ring (4096 x 32), against a 300 ms budget for real hardware.

## Screenshots

From the real-GPU check on Paul's Mac (see [results.md](results.md) for notes on each view).
Ground shots use each ring's default start view (#285).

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

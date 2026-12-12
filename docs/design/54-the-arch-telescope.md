# 54. The arch telescope (idea G4)

Status: **built behind `?flags=arch-telescope`, off by default; not yet seen on a real GPU** (see "As built"). Idea G4 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

Raise the telescope, point at a spot on the arch and zoom. The thread of land overhead becomes coasts, then valleys, then a single lake with cloud over it and evening coming on. Pin it. It is now a waypoint, and where the travel rules allow, a place you can go.

## How it works

- The arch lens that exists already turns a direction in the sky into a position on the ring. The telescope adds magnification.
- What you see through it is drawn from the same world function as the ground: the overview data for the far view, and one small patch of coarse terrain, plants, water and weather generated for the spot at the centre. It is drawn as an eyepiece image, lit by the real light at that place and time, with the haze of the air you are looking through.
- Zoom runs from 4 to about 200 times. At the top the patch is a few kilometres across; closer than that you have to go there.
- A readout names the province and the nearest notable feature and gives the distance round the ring and the local time of day there.
- Pinning makes a waypoint. Travelling uses the existing quick jump and, later, fast travel under whatever unlock rules those have (`2026-12-08-explore-reward-survey-and-travel`). The telescope itself never unlocks travel.

## What it builds on (checked on `main` at `4ae639e`)

- `apps/web/src/arch-lens` (flag `arch-lens`): reticle to ring position.
- `packages/worldgen`: overview data and the coarse sampling functions.
- `apps/web/src/quick-jump`, `waypoints`, `ring-atlas`.
- M3 weather for cloud and rain at the far place.

## Limits and risks

- Generating a patch for wherever the player points costs worldgen time; patches are small, cached and generated only when the view settles.
- A true narrow-angle render of the real far terrain would look better but needs the streaming system to load a second place at once. That is a later step if the eyepiece image is not convincing.
- What the telescope shows must match what you find when you get there. A test compares the two.

## As built: the patch (`worldgen-telescope-patch`, #4930)

- `telescopePatch(ctx, centre, widthM, timeS)` in `packages/worldgen/src/telescope` returns 128 by 128 texels of height, cover class, water kind, cloud and albedo.
- Patches snap to the terrain tile grid: the step is a power of two and the asked square sits inside the patch, 32 to 64 texels wide. A small change of aim gives the same patch.
- With texels up to 64 m the patch is cut from terrain tiles, so it is the ground you arrive on, rivers and lakes included. Wider patches sample the uncarved terrain function and mark sea only.
- Cover has no plant layer yet (plants live in the sim worker's ecology grid): grass country is split into dryland, grass and woodland by climate wetness.
- Only cloud depends on time, and it takes the ring's own time, never a previewed clock.
- Numbers and limits: `docs/log/2026-12-11-worldgen-telescope-patch.md`.

## As built: the eyepiece (`render-arch-telescope`, #4931)

- `ArchTelescopePass` in `packages/render/src/arch-telescope` draws one circular inset, 0.3 of the screen height in radius, late in the frame. `setView({ dir, zoom, patch })` opens it and `setView(null)` closes it. Closed, it makes no draw, no copy and no upload.
- The backdrop is the finished picture magnified: the pass copies at most 256 by 256 pixels round the aim and stretches them. Where the renderer has no scene copy to give, the inset is see-through outside the patch.
- The patch is placed by a ray from the eye to the far floor of the ring, worked out in 64-bit numbers on the CPU, then laid out flat round that point. It is lit with the sun and shadow of the far place (`lightAt` at the frame's time), shaded by its own slopes, dimmed by its cloud and hazed toward the backdrop with distance, so the join fades instead of ending on a line.
- The pass takes a plain patch shape (`ArchTelescopePatchInput`), because render may not import worldgen. A `TelescopePatch` fits it as it is.
- Not seen on a real GPU yet: that the zoom is smooth, that the join cannot be seen, and the 0.4 ms cost. Details: `docs/log/2026-12-11-render-arch-telescope.md`.

## As built: the page (`web-arch-telescope`, #4932)

- `?flags=arch-telescope` adds a Telescope button with the play controls on the right. The full stop key (`.`) or the button raises it and Escape lowers it. The wheel, a pinch, or the plus and minus buttons zoom from 4 to 200 times in steps of a quarter. While it is up the wheel does not change the fly speed.
- The telescope looks where the camera looks. The readout gives the province and sector, the nearest notable feature and how far it is from the centre, the shorter distance round the ring and which way, and the local time there on a 24 hour dial.
- The local time and the cloud in the picture use the ring's own time when the ring keeps real time (`ring-real-time`), never a previewed clock. Without that flag there is only the sim's clock.
- Pin saves an ordinary waypoint pin (the same store as the waypoints drawer, so no new browser storage) and sets it as the current waypoint.
- "Go there" is shown only when quick jump is switched on for the page (`?flags=arch-telescope,quick-jump`) and quick jump can plan a safe arrival. The arrival is quick jump's own: 80 m above the ground, flying. With quick jump off the readout says travel is not unlocked. The telescope adds no travel rule and lifts none.
- A new picture of the far ground is made when the aim has rested for 180 ms on a new block of ground. It is made on the page's main thread for now (#5147).
- Details and the walk-through: `docs/log/2026-12-11-web-arch-telescope.md`.

## As built: a sharper, deeper picture (2026-12-12, Paul's report)

Paul tried it on 2026-12-12 and found it "soooo slow" and the far side looked like "upscaled pixels". Measured on amber-hollow:

- **Slow:** the readout's nearest-landmark search (`featuresNear` over tens of km) took 2 to 5 s and ran every 250 ms. The fix is Antigravity's PR 5201 (#5193), not this change.
- **Coarse:** the patch snapped to a 128-texel block grid, so the eyepiece showed only 33 to 61 of its texels across the field, and the zoom stopped at 200×, a 33 to 262 km field. Haze then mixed toward a magnified copy of the scene, which read as blown-up pixels.

What changed:

- `telescopeView(ctx, centre, widthM, timeS)` in `packages/worldgen/src/telescope/view.ts`: a picture centred on the aim and exactly `widthM` wide. Far out it is 256×256 from the uncarved base height at the octaves for that texel size; within 64 m a texel it is 128×128 from the carved ground (`groundAndWaterAt`), so rivers and lakes match what you would find on foot. 26 to 115 ms in Node, made in the patch worker.
- The page asks for 1.3 times the field and a new picture when the aim drifts an eighth of the field or the zoom changes about 20%, so the eyepiece always holds about 200 texels across.
- The deepest zoom is per sighting (`telescopeMaxZoom`): enough for about 1 km of ground across the eyepiece, up to 1,000,000×. On amber-hollow that is about 50,000× at the far side. Wheel steps are 1.5× and smooth for trackpads.
- The pass takes 128 or 256 pictures (`size` on the patch), and haze fades to one air colour instead of the magnified scene.

Still owed: a look on a real GPU.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| AT1 | Eyepiece image or a true zoomed render | Eyepiece image first |
| AT2 | Can you see other players' fires and buildings through it | Fires yes (design 52); buildings with shared worlds |

## Flag and tasks

Flag: `?flags=arch-telescope`. 3 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `worldgen-telescope-patch` | `packages/worldgen` | M | 2 | A small picture of any place on the ring, from the world function |
| `render-arch-telescope` | `packages/render` | M | 2 | The telescope eyepiece: the arch magnified, with the far place drawn in |
| `web-arch-telescope` | `apps/web` | M | 2 | Raise the telescope, zoom, read, pin and go |

## When

Group 2, "with the Living Ring": starts when M3 is on by default (issue #4853). Tasks in an earlier group can start earlier, as the table shows.

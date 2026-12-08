# 23. Weather, atmosphere and water

Status: **proposal for Paul to edit.** Choices W1 to W3 are open. Biome look and caves
are covered by the foundation and concepts work, and life by 12; this section is about
air and water as systems.

## What is different about air on a ring

- **No planetary circulation.** Earth's trade winds and jet streams come from a
  sphere spinning under uneven sunlight. A ring's floor is flat and evenly lit at noon
  everywhere (shadow squares, 02) or by latitude bands that do not exist here. So
  there are no global wind belts. Weather is driven by **day and night**, by
  **terrain**, and by **water**.
- **Day and night drive it.** Where a shadow edge passes, land cools fast and the air
  over it sinks; where it emerges into light, it heats and rises. A band of wind and
  cloud follows each terminator. That gives the ring a weather pattern no planet has,
  and it is visible on the arch: lines of cloud at the edges of night.
- **The ring is a rotating frame.** Air moving along the spin direction is slightly
  heavier or lighter (it is moving faster or slower than the floor), and vertical
  motion is deflected. On small rings this bends storms visibly; on great rings it is
  negligible. Air moving across the ring (along the axis) feels no deflection.
- **Rim walls are the edge of the air.** Their height is not set yet; they must stand far
  above the air (proposed: at least 10 times its scale height). Air piles against them and pours down their faces: permanent cloud
  walls and downslope winds near the rims. Nothing spills over at that height.
- **Breaches.** A hole through the floor (03, 10) is a permanent drain: a vortex storm
  around it, low pressure for hundreds of km, and air thinning near the centre. A
  natural landmark and a hazard (27).

## How weather is generated: a function of place and time

Weather must agree between players (22) and between a link and a later visit with the
same `t` (07). A full fluid simulation of a ring cannot do that cheaply. So:

- **Weather is `f(seed, position, world time)`**, like terrain is `f(seed, position)`.
  Large patterns (terminator bands, rim walls, storm tracks, breach vortices) come
  from the day and night model and the terrain. Smaller cells come from noise fields
  moved along those patterns over time.
- Because it is a function, the same evaluation draws clouds on the arch (sky pass, at
  low detail) and around the player (at high detail), and they are the same clouds.
- **Near the player only**, a small local simulation adds detail that does not need to
  agree exactly: gusts, the shape of rising air on a ridge (for the glider, 21), rain
  streaks. It is seeded from the function, so it starts in the right state.
- World time for weather is the sim's time, which multiplayer servers share.

## Clouds and rendering

- **Far:** a 2D cloud coverage and height field per region, sampled by the sky pass for
  the arch and by far terrain for cloud shadows (04 asks for moving cloud shadows on
  distant land).
- **Near:** ray-marched volumetric clouds within tens of km, from the same field.
- **Precipitation, fog and lightning** are near-field effects driven by the field.
  Lightning flashes are limited in frequency for photosensitivity (30).

## Atmosphere

Scattering is covered in 04 (a flat slab near the player, an analytic limb for the
arch). Additions here:

- **Air density falls with height** as on Earth, so high plateaus and rim walls have
  thin air: shorter view haze, darker sky, a breathing hazard in survival.
- **Haze varies with weather and biome**, which is a large art direction dial (0011):
  clear air after rain shows the arch rising off the land; humid air hides it.

## Water

- **Seas** sit in basins sculpted into the foundation (10). Their level is fixed per
  basin by the generator. No tides: there is no moon. Wind waves come from the
  weather field.
- **Rivers** are generated from the height field: flow paths downhill to the nearest
  basin, with width from upstream area. Generated, not simulated, so they are on the
  arch too. Waterfalls appear wherever the path drops steeply.
- **The builders' problem:** on a real ring, erosion carries soil into the seas and
  never back. Something must lift it back: lore hook (28), and a type of builders' site
  (pumping works, sediment returns). This is a recommendation for the foundation and
  concepts work, not a decision here.
- **Dynamic water only near edits.** If digging opens a channel below a sea or river,
  a local cellular water simulation fills it, near the player only, and the result is
  stored as an edit (22). Elsewhere water is as generated.
- **Under water:** fog, colour shift and swimming (21). Rendering of the water surface
  is a near-field shader with screen-space reflection plus a cheap far-field version
  for the arch.

## Performance

Weather evaluation runs in the worldgen pool, by region and time step, never on the
main thread. The sky pass reads a small coverage texture. Volumetric clouds and rain
have their own GPU budget line in 08 and scale with quality.

## Open choices

**W1. How dynamic is weather?**
- (a) Static per region: each place has its fixed weather.
- (b) **Deterministic function of time**, plus local detail. *Recommended:* the sky
  changes, everyone sees the same storm, links stay reproducible.
- (c) Full simulation: richest, but cannot be shared or reproduced at ring scale.

**W2. Can players change water?** (a) No. (b) **Locally, by digging, stored as
edits.** *Recommended.* (c) Full fluid simulation everywhere.

**W3. Is weather dangerous in explore mode?** Recommended: no; storms are spectacle,
and hazards arrive with survival.

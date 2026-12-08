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

## Climate: the means weather varies around

Weather is a function of place and time; climate is its long-term average, a function of
place only. It is built first (03 step 3) and is what rivers (35), plants and survival
read. Code: `packages/worldgen/src/climate/` (`climateAt`, `climateInto`, `ringClimate`).

- **Rain comes from the sea, carried by a prevailing wind along the ring.** On a spinning
  ring the Coriolis force on air moving along the ring is vertical, not sideways, so
  there are no trade-wind belts; the prevailing wind simply runs spinward or against the
  spin (seeded per ring for now; tying it to the sweep of the light is a later choice).
- **A moisture march.** Once per ring, a coarse grid (256 to 1,024 cells around, 25
  across) is walked downwind round the ring, starting from the row's cyclic fixed point
  (the ring is closed, so laps repeat until the air entering the first cell stops
  changing). Over the sea, air recovers moisture over about 600 km. Over land it rains
  out over about 1,500 km, and faster where it is forced to climb (losing all but 1/e of
  its water over 2,500 m of rise). So coasts facing the wind are wet, continental
  interiors and the lee of uplands are dry. Each cell records its mean over its whole
  length, so a cell far longer than 1,500 km is not wet just because its upwind edge
  touches the sea. On rings whose builder layout is far larger than Earth's continents
  (great, orbital) both lengths stretch to half a builder cell: the builders water the
  interiors (return works, 35); and never less than one grid cell, the finest a coast
  can be placed.
- **Onshore flow across the ring.** Sea air also spreads from the centre line toward
  both rims, with the same lengths, at 0.45 of the strength of the wind along the ring;
  each cell keeps the wetter of the two. Without it, land that fills whole rows (the rim
  spill lands of wide rings) would never see moist air. The grid is then blurred across
  the ring's width.
- **Rain** = 1,100 mm a year x the grid's moisture factor x a province-scale noise term
  (e^(1.1 n), n in [-1, 1]: about x0.6 to x1.6 typically, x0.33 to x3 at the extremes;
  each province has its own weather character, 03) x warmth
  (about 6% more per °C), clamped to 15 to 6,000 mm. Land air never drops below 6%
  moisture: the builders' return works and rim cascades (35) keep a desert ring from
  going bone dry.
- **Temperature** = the ring's sea-level mean (14 °C, a seeded offset of -6 to +8 °C, colder
  under failing built light, warmer under thick air) - 6.5 °C per km of height - up to
  4 °C more under the rim walls, ±1.5 °C of province noise. Callers that know the real
  ground height pass it; otherwise the grid's coarse height is used.
- **Wetness** = rain / (rain + evaporative demand), demand = 350 + 45 mm per °C above
  freezing. Below about 0.2 is desert (rivers dry most of the year, 35), above about 0.6
  wet (braided channels, closed forest).
- **Cost:** the grid takes 5 to 25 ms once per ring per worker; a sample is under 1 µs.
  Both are pure functions of the RingSpec, fingerprinted in `golden/1-dev/climate.json`.

Seasons (12) and the day and night swing will modulate these means in the weather
function; the means themselves do not move.

## Water

Rivers, lakes, seas, waterfalls, how water moves when players dig, and how it is drawn
are in **35**. In short: rivers and lakes are generated first and the terrain is carved
to fit; seas sit in basins in the foundation (10) with no tides; rain from this
section's weather feeds the rivers; water moves for real only near edits.

## Performance

Weather evaluation runs in the worldgen pool, by region and time step, never on the
main thread. The sky pass reads a small coverage texture. Volumetric clouds and rain
have their own GPU budget line in 08 and scale with quality.

## Open choices

**W1. How dynamic is weather: decided.** A deterministic function of place and time,
plus local detail (decision `2026-12-08-weather-function-of-time`).

**W2. Can players change water?** (a) No. (b) **Locally, by digging, stored as
edits.** *Recommended.* (c) Full fluid simulation everywhere. Detailed in 35 (WA2, WA3).

**W3. Is weather dangerous in explore mode?** Recommended: no; storms are spectacle,
and hazards arrive with survival.

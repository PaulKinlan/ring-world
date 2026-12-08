# Concept sketch 02: the world from the ground

An interactive, animated sketch of the landscape seen from the ring floor: terrain,
water and builder towers around you, with the ring sky from sketch 01 above.

- **Open:** `index.html` in any browser with WebGL 2. One file, no build, no dependencies.
- **Made by:** Claude (Fable 5.2), 2026-12-07. A hand-written fragment shader: the sky code from sketch 01 plus a ray-marched height field. No external assets.
- **Stills:** `stills/` holds reference frames rendered from the sketch.

## What it is for

A first look at mood and scale at eye level: how the ten province themes (design 15)
read as land, how light behaves on terrain under each day and night scheme, and how
the arch sits over a landscape.

## Controls

Province, ring class, day and night scheme, time of day, air clarity and eye height.
The camera drifts spinward (toward the arch) unless stopped. Drag to look, scroll to zoom.
With the picture focused, the arrow keys look around and plus and minus zoom.

## What is physical and what is not

Physical: the whole sky, the upward curve of the floor on small rings, light direction
and colour through the day, shadows from a low star, tower sizes and distances.

Placeholder: terrain shape (noise, not world generation), materials, water, cloud
shadows, and the towers (plain blocks, 1 to 3.5 km tall). No plants, animals or buildings.

## Second pass (2026-12-08)

Paul found the first pass bland and plain. The sketch now has ten provinces, each with
its own landform as well as its own colours: dome forest, mirror water, stepped banded
mesas, stone needles, flower downs, glowing lava, banded ice, a night fen that lights
itself, sharp dunes, and a builder coast. Each province opens on the ring, time of day
and eye height that suit it; all of those can still be changed.

Rough edges: step lines on the needles, blurry near ground when the eye is high,
Stillwater pans shows little land, and the growth domes are plain blobs.

## What it showed

1. **Shadow-plate rings have noon light all day.** Terrain is lit from straight above,
   so slopes read by shade only and nothing casts a long shadow. Mountains still work;
   flat provinces look flat. They will need cloud shadows, tall things and strong
   material contrast to stay interesting.
2. **Orbiting-star rings get the drama cheaply:** long shadows and warm light at dusk
   do a lot of work in the mountains.
   **But on a wide ring the star sets behind the arch, not the horizon.** With the star's
   path tilted 12 degrees, the far side of the tuned ring covers it once it is lower than
   about 13 degrees, so the land goes into shade before any sunset. The small ring loses
   it below about 8 degrees; the narrow orbital keeps it to the horizon. Ring width and
   tilt decide whether a ring has sunsets at all.
3. **Flat land at eye height hides almost everything.** From 1.7 m on a plain the world
   is a thin strip. Height, even 50 m, changes the view completely. Province design
   should give the player rises to stand on.
4. **Tall builder structures are the best scale cue.** A 3 km tower at 20 km reads
   instantly, where a mountain range does not.
5. **Glowing accents carry night provinces.** At night the arch and anything emissive are the picture.
6. **CPU and GPU maths disagree.** The camera's ground height is computed in JavaScript
   and the terrain in the shader. With ordinary 64-bit maths the two produced different
   terrain and the camera stood in the wrong place. It was fixed here by forcing 32-bit
   maths in JavaScript. This is a live example of why the design generates
   gameplay terrain in one place only (design 05, decision 0013).

## Known limits

Checked only in headless Chrome with software rendering. Frame rate on real hardware is
untested; the sketch renders at 80% resolution to be safe. Water provinces can start
with little water in view; drift forward or raise the eye height. Rim walls do not
shade the ground in this sketch, only the far side of the ring floor does.

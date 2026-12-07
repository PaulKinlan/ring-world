# Concept sketch 01: the sky from the ground

An interactive, animated sketch of what you see standing on the inner surface of a
ring, for each ring class and day and night scheme in the design.

- **Open:** `index.html` in any browser with WebGL 2. One file, no build, no dependencies.
- **Made by:** Claude (Fable 5.2), 2026-12-07, written by hand as a fragment shader. No external assets.
- **Stills:** `stills/` holds reference frames rendered from the sketch.

## What it is for

Deciding by eye. It was made to inform D1 (which ring a new player sees first) and to
check the claims in `docs/design/01-physics-and-scale.md` and `02-star-and-day-night.md`.

## How it works

For every pixel, a ray from the eye is intersected analytically with the ring (a
cylinder), the rim walls, the shadow plates and the star. This is the "sky layer"
described in `docs/design/04-rendering.md`, so the shader is also a first study for
the step 3 prototype.

Physical (computed from the design doc formulas): arch shape, width and position; rim
walls; star size; where day and night fall; shadow plate geometry and eclipses; the
length of air each ray passes through.

Art-directed (placeholders): all colours; the land and sea pattern, which is a
band-limited fractal and not world generation; clouds; haze strength; glare and
exposure; the flat ground underfoot. The atmosphere is a uniform 30 km shell.

## What it showed

1. **Great ring:** the arch is a thin line overhead, flaring only in the last few
   degrees above the haze. In daylight you see it as dashes: the lit segments between
   plate shadows. At night it is the main feature of the sky.
2. **Orbiting-star rings lose the arch by day.** When it is day where you stand, the
   part of the ring overhead is in night and vanishes against the bright sky. The arch
   is a night-time sight on these rings, when the far side is lit.
3. **Orbital scale:** the arch is under a pixel wide. Its sky is about the sunrise and sunset.
4. **Tuned ring:** the only size where the arch shows readable land and sea overhead
   while the ground still looks flat.
5. **Small ring:** rim walls dominate the view to both sides, and thick air along the
   ring hides the rising land sooner than expected. Air clarity matters most here.
6. **Eye height matters.** From 2 m the ground meets the haze in a hard line. From a
   few hundred metres the land visibly recedes into it. First views should be from high ground.

## Palettes

The page also holds first star palettes (yellow, orange, red dwarf, white, binary) and
six province palettes (glass plains, spill mountains, drowned gardens, ember steppe,
long night, machine coast). They are proposals for step 2, with hex values on the page.

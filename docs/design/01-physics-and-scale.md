# 01. Physics and scale

## The basic idea

A ring spins around its axis. On the inner surface, spin feels like gravity pointing
outward, away from the axis, which is "down". The surface faces the axis, so the middle
of the ring is "up". Rim walls at both edges hold the air in.

Formulas (r = radius, w = width, g = surface gravity):

- Spin speed: `v = sqrt(g * r)`
- Rotation period: `T = 2 * pi * r / v`
- Area: `A = 2 * pi * r * w`
- How far the ground has risen at distance d ahead of you (small d): `rise = d^2 / (2 * r)`
- A point a fraction of the way round the ring, at angle phi from you, appears at
  elevation `phi / 2` above level, at distance `2 * r * sin(phi / 2)`.
- Apparent width of the arch there: `w / (2 * r * sin(phi / 2))` radians.
- Atmospheric scale height (Earth-like air): `H = H_0 * (g_0 / g)`, with `H_0 = 8.5 km`
  at `g_0 = 9.80665 m/s^2`. Rim walls must stand at least `12 * H` tall to hold the air
  (`102 km` at `1 g`, `204 km` at `0.5 g`).
- Self-buckling trunk height (Greenhill): `h_crit` scales as `(E * d^2 / (rho * g))^(1/3)`
  for wood stiffness `E`, density `rho` and trunk diameter `d`. Holding trunk diameter `d`
  fixed gives `h / h_0 = (g / g_0)^(-1/3)` (`~1.5x` at `0.3 g`, `~0.87x` at `1.5 g`);
  holding trunk proportions `d / h` fixed gives `h / h_0 = (g / g_0)^(-1)`.

## Four reference sizes

All at 1 g. Figures computed from the formulas above.

| | Great ring (Niven scale) | Orbital (Banks scale) | Small ring (Halo scale) | Bishop ring |
| --- | --- | --- | --- | --- |
| Radius | 153 million km | 1.86 million km | 5,000 km | 1,000 km |
| Width | 1.6 million km | about 6,000 km | 320 km | 500 km |
| Spin speed | 1,225 km/s | 135 km/s | 7 km/s | 3.13 km/s |
| Rotation period | 9.1 days | 24 hours | 75 minutes | 33.4 minutes |
| Area | 3 million Earths | 137 Earths | 2% of Earth | 0.6% of Earth |
| Star | At the centre | Ring orbits it | Ring orbits it, or artificial light | Ring orbits it, or artificial light |
| Ground rise 100 km ahead | 3 cm | 2.7 m | 1 km | 5 km |
| Ground rise 1,000 km ahead | 3 m | 270 m | 100 km | wraps round |
| Arch width overhead | 0.3 degrees | 0.1 degrees | 1.8 degrees | 14 degrees |

For comparison, the Sun and Moon are each about 0.5 degrees wide in Earth's sky.

## What you would actually see

This is the most important finding of the design phase, because it is not what most
ringworld art shows.

**On a great ring** the ground is flat to the eye. There is no horizon in the two spin
directions: the land simply continues until haze swallows it. Above the haze the arch
emerges, tens of degrees wide near its base, narrowing to a thread thinner than the Moon
as it passes overhead behind the star. An Earth-sized continent on the arch is far too
small to see. What you can see is banding: ocean and land at the scale of many Earths,
and the checker pattern of day and night. The grandeur is real but abstract, a clean
blue-white ribbon. To the two sides, the rim walls are 800,000 km away and invisible.

**On an orbital** the picture is similar but thinner: flat ground, a bright hairline
arch. Its strength is the sky: a real sunrise and sunset, and at night the far side of
the ring is in daylight and shines.

**On a small ring** the ground visibly curls upward within a few tens of kilometres.
You can see rivers, coasts and cloud systems on the rising land, then on the arch
directly overhead, a few thousand kilometres away. It is the most immediately dramatic
view, and the least vast. You could walk round it.

**A tuned ring** is an option the physics allows: choose radius and width for the
picture. For example radius 100,000 km and width 20,000 km gives ground that looks flat
underfoot (50 m of rise at 100 km), an arch 6 degrees wide overhead, 25 Earths of area,
and a 5.6 hour rotation. The star cannot sit inside it, so it would use the orbital day
and night scheme, which makes the rotation period its day length.

Paul decided (0009) that all of these are in the game as ring classes. Which one a new
player sees first is open decision D1.

## Walking physics

- Gravity is constant and points outward. Locally the world is a flat plane, exactly so
  for great rings and near enough for small ones over a few kilometres.
- Coriolis and tidal effects on a walking person are negligible at every size above
  (on the small ring, about 0.2% of gravity at a sprint). They are ignored for walking
  and will only matter for flight and ballistics.
- The ring itself needs impossible material strength at great ring scale, and a ring
  around a star is not gravitationally stable without station-keeping. Both are accepted
  as givens of the setting, and both are useful lore hooks.

## Atmosphere

Air is held by spin gravity and rim walls, so it forms a layer about as deep as Earth's
over a flat floor. Consequences for the look:

- Looking along the ground you look through far more air than on a planet, because the
  ground never curves away. Distant land fades into haze instead of dropping below a horizon.
- Looking up you see through one thin layer, then vacuum, then the arch. The arch has
  its own thin blue skin of air when seen from far away.
- Realistic haze would hide a lot. How clear to make the air is an art direction choice.

## Leaving the ring

The ground is moving sideways at the spin speed. Anything released below or beyond the
ring departs on a straight line at that speed (1,225 km/s on a great ring). Getting off
means going over or through a rim wall, or through the floor, and matching speed with
the ring is the hard part of arriving. This shapes the later travel design: likely
places are rim wall ports and structures at the axis.

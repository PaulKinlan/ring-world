# Climate model: moisture carried along the ring by a seeded prevailing wind

- Status: proposed
- Date: 2026-12-08
- Decided by: Claude Code (Claude Opus 5.5), for #339; awaiting Paul

## Context

Rivers (35) need rainfall, and plants and survival will need rainfall and temperature.
Design 03 asks for "temperature from altitude and day length; moisture from distance to
water and prevailing wind", and weather must be a pure function of place and time
(decision `2026-12-08-weather-function-of-time`). Nothing chose a wind direction or a
temperature level.

## Decision

- Climate (annual means) is a pure function of the RingSpec, built once per ring as a
  coarse moisture grid walked downwind, then sampled with province-scale noise
  (design 23, "Climate").
- The prevailing wind runs along the ring, spinward or against the spin, chosen by the
  ring's seed. (On a ring the Coriolis force on air moving along it is vertical, so
  there are no trade-wind belts to set a direction.)
- Every ring is tuned by its builders to a habitable mean: 14 °C at sea level with a
  seeded offset of -6 to +8 °C; failing built light cools it, thick air warms it. Star
  luminosity and distance do not enter, since the builders chose the distance.

## Consequences

- Rain shadows and dry continental interiors line up with the wind, so a player can
  read the land: wet coasts on one side of every upland.
- Alternatives left open: tie the wind to the direction the light sweeps (needs a fixed
  sign convention for shadow plates and orbits), or derive temperature from star
  luminosity and distance (would make many generated rings frozen or scorched).
- Changing any of this changes rivers and their golden hashes, but nothing saved.

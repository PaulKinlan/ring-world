# 02. The star, and day and night

Where the star sits decides how the sky behaves. There are three workable schemes.
Because rings are parameterised (see 03 and 05), the engine can support more than one,
and different rings in the universe can use different schemes.

## Option A: star at the centre, shadow squares (Niven style)

The star sits on the axis. The ring surface always faces it, so without help it would be
noon everywhere, for ever. An inner ring of huge opaque plates orbits between star and
ring, and each plate casts a moving patch of night.

- **Sky:** the star is fixed at the zenith and never moves. No sunrise, no sunset, no
  long shadows, no seasons. Light is always top-down.
- **Nightfall:** a shadow edge sweeps across the land. Dusk is the partial eclipse as a
  plate slides over the star's disc, a few minutes to an hour depending on tuning.
  From a height you can watch the terminator coming.
- **Night sky:** the star is gone, the corona may glow round the plate, and the arch is
  a chain of bright day segments and dark night segments stretching up and over.
  This is the signature image of the setting.
- **Free parameters:** day length and the day to night ratio are set by plate count,
  plate size and plate speed, not by the ring's spin. Any value is plausible.
- **Weakness:** flat noon lighting all day is hard to make beautiful. Mitigations are
  rich dusk and dawn, cloud shadows, tinted plate edges, and tall terrain.
- **Only works** for rings large enough to have a star inside: great rings.

## Option B: ring orbits a star, tilted (orbital style)

The ring is small compared to its orbit and circles a star like a planet does. Its axis
is tilted so the star's light falls on the inner surface. Spin carries you through
light and dark.

- **Sky:** the star rises over the up-curving land, crosses the sky and sets. Familiar
  golden hours and long shadows. One rotation is one day.
- **Night sky:** the opposite side of the ring is in daylight and glows overhead.
- **Seasons:** possible through axis tilt and orbit.
- **Free parameters:** day length is tied to radius and gravity (1.86 million km gives
  24 hours at 1 g). Smaller rings have short days unless gravity is lower.
- **Weakness:** less strange. It reads as "a planet, bent".
- **Works for** orbitals, small rings and tuned rings.

## Option C: artificial light

No natural day cycle. Light comes from built things: a luminous line along the axis, a
small artificial sun on a track, or mirrors on the rim. Day and night are whatever the
builders chose, and can be broken, flickering or different in different regions.

- **Sky:** fully art-directed.
- **Strength:** great for variety between rings, for ruins, and for small rings.
- **Weakness:** least grounded. Best as a variation, not the flagship.

## Comparison

| | A: shadow squares | B: orbital | C: artificial |
| --- | --- | --- | --- |
| Star in sky | Fixed overhead | Rises and sets | Designed |
| Lighting variety through the day | Low | High | Any |
| Strangeness | High | Medium | High |
| Night arch | Day and night checker | Bright daylit ribbon | Any |
| Ring sizes | Great rings only | Up to orbital scale | Small rings |
| Rendering difficulty | Medium (plate shadows, penumbra) | Low | Low |

## Recommendation

Build the day and night system as a pluggable "light source" on the ring spec, with A
as the flagship (it matches Paul's leaning and gives the most distinctive image), and B
implemented second because it is cheap and is needed for any ring too small to hold a
star. The step 3 prototype should show A and B side by side so the choice is made by
looking. This is open decision D2.

## Failure as content

A ring's light system can be damaged. A stalled plate gives a land of permanent night
beside a land of permanent day. A missing plate gives a region with double-length days.
These are cheap to generate and give strong regional identity and, later, survival
pressure.

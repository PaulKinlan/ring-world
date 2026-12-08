# 13. Fast travel across a ring

Design input from Paul (2026-12-07): the great ring is interesting, and it will need a
quick way to get across it.

Status: **options for discussion.** Nothing here is decided.

## Why it is needed: the numbers

A great ring is 1.6 million km wide and about 960 million km round.

| Speed | One sector (10,000 km) | Across the width | Quarter of the way round |
| --- | --- | --- | --- |
| Walking, 5 km/h | 83 days | 37 years | thousands of years |
| Aircraft, 1,000 km/h | 10 hours | 67 days | 27 years |
| Fast transit, 10 km/s | 17 minutes | 44 hours | 9 months |
| Extreme transit, 1,000 km/s | 10 seconds | 27 minutes | 2.8 days |

Even at 1,000 km/s, close to the ring's own spin speed, the far side is days away.
So real-time travel alone cannot cover a great ring. Something has to give: the
journey is compressed, skipped, or instant.

## Options

**1. Rim transit.** A track along the top of each rim wall, above the air. No drag, so
any speed. It is also the best view in the game: the whole ring laid out below and the
arch ahead. Travelling against the spin at spin speed makes you weightless, which is a
free piece of spectacle. Weakness: the rim is up to 800,000 km from the middle of the ring.

**2. Under-floor tubes.** Evacuated tunnels in the builders' layer just above the ring
foundation, with stations at the surface. A network, like a metro for a world. This
ties directly to digging (10): you can find a buried station by digging down, and
broken sections are places to explore and, later, repair.

**3. Gates.** Builder-made portals between fixed points. Instant, simplest to build,
least physical. Works at any scale including between rings.

**4. Flight.** Player aircraft or gliders for regional travel, hundreds to thousands
of km. Useful everywhere, but cannot solve the great ring alone.

**5. Travel by address.** Every place has a URL (07). In an explore or creative mode,
opening a link simply puts you there. In survival this would be limited, for example
to stations you have discovered.

## How the journey is handled

| Approach | Feel | Cost |
| --- | --- | --- |
| Instant cut | Convenient, no sense of distance | Lowest |
| Compressed ride | A short, beautiful sequence: the land streaks by, the day and night bands flick past, the arch swings | Medium: needs fast far rendering |
| Real time | True scale, only viable for short hops | None extra, but hours of waiting |

## Recommendation

Layer them, each for its own distance:

- **Local:** walking, and later vehicles.
- **Regional:** flight.
- **Across the ring:** an under-floor tube network with a compressed ride, with
  stations as things you discover (and dig for). Rim transit as the scenic long-haul
  line, reached by tube.
- **Explore mode:** travel by address, unrestricted.
- **Between rings (later):** gates or ships, to be designed with off-ring travel.

The compressed ride is worth the effort because it is the one moment the player feels
the true size of the ring.

## Consequences

- The world must generate fast at very low detail along a path (the "far terrain" and
  sky layers in 04 already do this).
- Stations are generated features with a ring-wide layout, decided at the builder
  layout level (03), so that the network is coherent and the same for everyone.
- In multiplayer, arriving somewhere means joining that region's server (05).
- Small rings do not need any of this: you can fly round one in hours.

## Open questions for Paul

1. Should long trips be instant, or a short compressed ride you watch?
2. Is the network something you find and repair (survival flavour), or always available?

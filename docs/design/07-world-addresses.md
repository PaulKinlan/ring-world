# 07. World addresses (shareable URLs)

Requirement from Paul (decision 0008): a clean URL syntax for world generation, so
that people can share a link and the other person arrives in the same world.

Status: **accepted** by Paul on 2026-12-07, including named sectors and the promise
that links keep working. Parameter names and other fine details can still change until
public release.

## Principle: the URL is the world

A world is generated from a seed and nothing else, so the link can carry everything
needed to rebuild it. No account, no database, no server lookup. Paste the link, get
the place.

## Shape

```
https://<site>/r/<ring>                          a ring
https://<site>/r/<ring>/<sector>                 a region of that ring
https://<site>/r/<ring>/<sector>/<x>,<y>         an exact spot
```

Examples:

```
/r/amber-hollow
/r/amber-hollow/tavu-mirel
/r/amber-hollow/tavu-mirel/4821.3,-112.8
```

### `<ring>`: the name is the seed

- Any lowercase words joined by hyphens: `amber-hollow`, `pauls-first-ring`, `42`.
- The ring's seed is a hash of the name. **Typing any name gives a valid, unique ring.**
  This is the "configure or generate" entry point: invent a name and see what you get.
- "New world" in the game picks a random pronounceable two or three word name.
- Rings in the universe map have names produced the same way, so a ring found by
  travelling and a ring typed by hand use one mechanism.
- Names are normalised (lowercase, spaces to hyphens, punctuation dropped) so links
  survive being retyped or spoken aloud.

### `<sector>`: a pronounceable region name

A great ring is about a billion kilometres round. Raw coordinates for that are 12-digit
numbers, which are neither clean nor memorable. Instead the ring is cut into a regular
grid of sectors (about 10,000 km square on a great ring, smaller on small rings), and
each sector's grid index is encoded as two made-up pronounceable words, such as
`tavu-mirel`. The encoding is reversible, so no lookup table is needed.

A link that stops at the sector drops you at a good viewpoint in it.

The syllable table, the numbering and the 4-bit typo check are specified in
`docs/decisions/2026-12-08-sector-word-encoding.md` and implemented in `packages/address`.

### `<x>,<y>`: position inside the sector

Kilometres from the sector's centre: `x` along the ring in the spin direction, `y`
across it. Up to three decimal places, which is one metre. Short numbers, because
sectors are small compared to the ring.

## Optional extras, as query parameters

Only present when they differ from the default, and always in this order, so the same
place always produces the same link.

| Parameter | Meaning | Example |
| --- | --- | --- |
| `t` | Time of day, 0 to 1 through the local day | `t=0.82` |
| `look` | Heading and pitch in degrees | `look=270,15` |
| `alt` | Height above ground in metres, when not standing | `alt=1200` |
| `gen` | World generator version, when not the latest | `gen=2` |

## Configured worlds

To set a world's properties by hand instead of letting the name decide, add overrides.
Anything not listed still comes from the name.

```
/r/amber-hollow?class=great&light=squares&day=30h&ocean=0.6&star=orange
```

| Parameter | Values |
| --- | --- |
| `class` | `great`, `orbital`, `small`, `bishop`, `tuned` |
| `radius`, `width` | Ring radius and width in km, instead of or as well as `class` |
| `light` | `squares`, `orbital`, `artificial` (see 02) |
| `day` | Day length, such as `6h` or `3d` |
| `g` | Gravity in g |
| `ocean` | Ocean fraction, 0 to 1 |
| `star` | `yellow`, `orange`, `red`, `white`, `binary` |
| `ends` | `rim` (default, omitted) or `caps` (closed cylinder) |
| `bands` | `1` (default, omitted) or even `2`..`12` alternating land/window strips |
| `generator` | `ring-v1` (default, omitted), `oneill-habitat-v1`, `oneill-banded-v1`, `topopolis-v1`, or another generator id |

Impossible combinations (shadow squares on a small ring) are corrected to the nearest
valid one, and the address bar updates to show what was actually built.

## Behaviour

- The address bar updates as you walk (a few times a minute, without adding to the
  back button history), so copying the URL at any moment shares where you are.
- A "Share" button copies the link with your current view and time of day.
- Links open with a preview: the ring's name, class and a generated thumbnail.

## Keeping links working

A link is only useful if it still shows the same place next year. Changes to the world
generator would otherwise move mountains under old links. So:

- The generator has a version number. Once the game is public, a released version is
  never changed, only succeeded.
- Links made on an old version carry `gen=N` and keep loading that version.
- Before public release there is no such promise, and links may break.

Paul has accepted this commitment (decision 0008). In practice each released generator
version gets golden tests that must pass for as long as the game exists.

## Reserved for later

| Path | For |
| --- | --- |
| `/w/<ring>/...` | The ring's one shared world (decisions `2026-12-08-one-public-world-per-ring` and `2026-12-08-shared-world-address`): the same ring, sector and position as `/r/`, plus the changes players have made. `/r/` is always the untouched generated ring. |
| `/u/<universe>/...` | Alternative universes with their own map of rings. |
| `?join=<code>` | Join a friend's live session at this place. |

# 15. Province themes

Paul's direction (2026-12-08, decision `2026-12-08-vivid-varied-provinces.md`): the first
landscape concepts were bland and plain. Provinces need a much wider range and far more
colour. Some land can be desert, but desert is one theme among many, not the default.

## Rules for a province theme

1. **A theme is a shape, a palette and a light, not a recolour.** Each one has its own
   landform (domes, needles, steps, mirror water, dunes), not only its own colours.
2. **Nothing is Earth by default.** Growth can be crimson, water can glow, rock can be
   striped violet. A ring is an engineered garden left alone for a very long time.
3. **Readable from far away.** A province is identified by silhouette and dominant hue
   from the arch overhead as well as from the ground (03).
4. **Each theme has one thing you want to walk to.** A needle, a mirror, a glowing lake.
5. **Quiet themes exist on purpose,** as rest between loud ones, and they are the minority.
6. **Each theme says what is under it** (16), so the surface hints at the caves below.

## How strange: it varies per ring

Decided by Paul on 2026-12-08 (decision `2026-12-08-province-strangeness-per-ring.md`).
Each ring has a **strangeness** value set by its seed, part of the `RingSpec`. On a
familiar ring the themes stay close to places a player could recognise: green growth,
blue water, grey and brown rock, with one or two surprises. On a fully alien ring
anything goes. The intent is one dial for land and life, so a ring's land and its
living things agree with each other. How alien life is remains open decision L1 in 12,
where per-ring strangeness is the recommended option; if Paul picks it, both read the
same value.

What strangeness changes in a theme:

- **Palette:** how far growth, water and rock colours may move from familiar ones.
- **Landform:** how often the unusual operators appear (needles, domes, mirror pans,
  glowing liquid) compared with hills, plains, coasts and mountains.
- **Mix:** how many loud themes a ring has next to quiet ones.

Rule 2 above ("nothing is Earth by default") therefore applies in full only at the high
end. The first set below is drawn near the high end; each theme needs a familiar
version too, for example Redwold as a deep green and copper forest of very large trees.

## First set (concept sketch 02)

| Theme | Landform | Colour | Under it |
| --- | --- | --- | --- |
| Redwold | Forest of dome-crowned giants | Crimson, rose and orange over dark soil, teal water | Root halls |
| Stillwater pans | Salt flats under a hand of still water | White and pink land, mirror water that reflects the arch | Flooded galleries |
| Banded reach | Stepped mesas of layered rock | Rust, cream and violet bands, turquoise water | Slot caves in the bands |
| Needle sea | Stone needles up to a kilometre tall in a shallow sea | Turquoise, pale sand, green caps | Sea caves at the waterline |
| Bloom downs | Rolling downs | Green with drifts of yellow, violet and pale pink flower | Few |
| Ember breach | Cracked black rock where the foundation has failed | Black and glowing orange | Ember tubes |
| Blue shelf | Banded ice and snow at the rim | Blue, white, unnatural cyan melt lakes | Blue hollows |
| Glow fen | Night marsh under a stalled shadow plate | Near black, with green-white water and violet growth that gives light | Root halls |
| Amber erg | Sharp-crested dunes | Deep amber with blue shadow | Buried builder works |
| Machine coast | Builder towers along a bright sea | Pale stone, teal, signal yellow | The undercroft |

Still wanted, not yet sketched: sky-reaching reef or coral country, floating or hanging
land near the rim walls, storm country, a province that is mostly cloud forest, and
provinces defined by sound or weather more than colour.

## How this lands in generation

A theme is data (09: one file per theme): landform operators with their parameters,
a palette, material set, life set (12), cave set (16) and a light mood. Province borders
blend the parameters, so a Redwold edge thins out into Bloom downs without a line.

## Open points

- **P2.** Whether every ring draws from one shared theme list or each ring class has
  its own set.

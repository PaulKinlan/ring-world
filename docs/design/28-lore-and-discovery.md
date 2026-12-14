# 28. Lore and discovery

Status: **proposal for Paul to edit.** Choices LO1 to LO3 are open. The setting is
original: Niven is the physical reference only (00). No names, species or story are
borrowed. Tone varies per ring, and the first ring is old, failing and mostly empty
(decision `2026-12-07-tone-varies-per-ring`).

## What lore is for

A reason to keep going. The core loop (20) needs a pull beyond the next view, and the
pillar "built by someone" (00) says the ring itself is the story: who made it, why,
what went wrong, and why there are many rings.

## Two layers

### 1. Generated: each ring's own history

From the ring seed, the generator writes a short history as data, and every builders'
site on that ring is consistent with it:

- **Builder culture:** a style family (03), a written script, a few naming habits.
- **Era and condition:** how long ago it was built; what has failed (shadow plates,
  repair systems, a breach, a drained sea) and in what order.
- **What remains:** working systems, dead systems, other visitors who came and left.

Sites express it: a station with its map; a maintenance hall whose machines still
run; inscriptions; a sealed room in the builders' layer (10); a breach with wreckage
round it. A site's content is generated from its place in the history, so two sites
on the same ring agree, and every player sees the same story for the same ring.

### 2. Authored: one thread across rings

A small, hand-written story that spans the universe: fragments that only make sense
together, found one or two per ring, in generated sites chosen by rule. It answers,
slowly, why the rings exist and where their makers went. It is short by design (tens of
fragments, not hundreds), because the generated layer carries the volume.

## The builders' script

Each ring culture has a procedural script: glyph shapes from the seed, a consistent
vocabulary for the things you see (water, station, danger, the plates). At first it is
unreadable. Survey upgrades (20) and repeated sightings decode words, and signs start
to make sense: "station, 40 km, spinward". **Decoding is progression**, and it makes
every sign in the world worth surveying.

## Discovery as content

Every lore site is also a discovery (20): it is in the atlas, it has an address, it
can be shared. The atlas page for a site shows what you have decoded about it.

## Mysteries that need no text

Things the player can see and wonder about before reading anything: the smooth
foundation at the bottom of every dig (10); shadow plates and what holds them; the rim
walls; breaches; machines still repairing a land nobody lives in; other rings visible
as stars.

## Three-site expeditions (prototype, #5985)

A small mystery spread over three real places, solvable in any order. A **Witness** shows
something odd (a waterline on a dry peak, a split footing). An **Explanation** carries a
carved engineering record. A **Consequence** shows what is still there (the low shore the
water drained to, a broken cleft). Each clue makes sense alone. Each one also leads to the
next, by a recurring glyph, the record's arrow, or a landmark seen from the last place. Each
reads deeper once the others are found. When all three are found, the player can say what
happened, using this ring's own history.

- **Only true stories.** A story family is offered only if the ring's generated history holds
  its event: water loss, breach, light failure, or the last maintenance round, which every ring
  has. A ring is never told of a flood it never had.
- **Real, reachable places.** Sites are generated landmarks, ruins, stations and terrain
  features. Each must stand on dry, gentle land outside O'Neill glass. The legs between them
  must not cross deep sea or lake, and every pair must be 250 m to 4.5 km apart. The search is
  bounded, and the sites are the same for any point in a 4,096 m region.
- **Skip cleanly.** If no family has a qualifying trio, nothing is offered.
- **Played gently.** A quiet hint points to the nearest site. The decoder's clue card shows the
  evidence. One journal entry and one reward (the record's glyphs) are given per incident,
  whatever the visit order. Progress is kept per ring across reloads.
- **No cost unless asked.** The prototype is behind `?flags=lore-expedition`. Even with the
  flag on, nothing is planned until the player studies an inscription.

Code: `packages/worldgen/src/lore/expedition/` (plan and words), and
`apps/web/src/lore-decoder/expedition-*.ts` (progress, arrival, card).

## Rules

- Original names and terms throughout. "Shadow squares" is a working label (00).
- Lore content is data: one file per fragment, site type or culture element (09).
- No text that only makes sense in one language: fragments are short, and the
  procedural script is visual first.

## Open choices

**LO1. How much authored story?**
- (a) None: generated histories only.
- (b) **A short authored thread across rings on top of generated histories.**
  *Recommended:* a reason to travel between rings, at a writing cost we can control.
- (c) A full narrative campaign.

**LO2. Are there living people anywhere?** Population varies per ring (03). Recommended:
the first ring has none; some later rings have remnant communities, designed with
survival.

**LO3. The builders' script as progression?** Recommended: yes.

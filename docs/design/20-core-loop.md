# 20. Core loop: what a player does before survival exists

Status: **proposal for Paul to edit.** Choices marked C1 to C3 are open.

The first release is a walk (00). A walk on its own is a tech demo, so this section
says what a player does with it, minute to minute and over a session, without hunger,
combat, crafting or an economy. Survival (27) later adds pressure to this same loop.
It does not replace it.

## The loop in one line

**See it, go there, find out what it is, keep it, share it, and see the next thing.**

The arch overhead and the haze ahead always show something worth walking, flying or
riding to. Getting there shows something new. The pillar "the sky is the map" (00)
becomes the loop.

## Three time scales

| Scale | What the player is doing | What they get |
| --- | --- | --- |
| Minute | Walking, climbing, gliding; pointing the survey tool at things; taking pictures | A name, a distance, a fact; a nice picture |
| Hour | Reaching a landmark seen from far away; finding a builders' site or a transit station | An entry in the atlas; a new travel link; a lore fragment (28) |
| Session and beyond | Filling in a ring's atlas; opening the transit network; moving on to other rings (29) | A ring that is "theirs" because they surveyed it; links to share |

## The verbs

1. **Look and point (survey).** One tool from the first minute. Aim at anything (a
   tree, a mountain, a storm, a point on the arch 200 million km away) and it says
   what it is and how far. This is the "point at a spot on the arch and be told how far"
   test from 04, turned into the main verb. It costs one ray query to the terrain
   service and one low-detail world function lookup for sky hits.
2. **Mark.** Put a waypoint on anything you surveyed. Waypoints on the arch stay
   correct as the ring turns, because they are ring coordinates.
3. **Travel.** Walk, run, climb, glide (21). Then regional and ring-wide travel (13).
4. **Discover.** Arriving at a surveyed thing, or finding something you did not
   survey, records it in the **atlas**.
5. **Record.** Photo mode. Every picture carries its world address (07), so a picture
   is also a link back to the place.
6. **Share.** Copy the link, or the picture with its link.

## What counts as a discovery

Each one is generated, deterministic from the seed, and so the same for every player
holding the same link.

| Kind | Examples | Source |
| --- | --- | --- |
| Landforms | The tallest peak in a sector, a canyon, a waterfall, an inland sea | Height field and water (23) |
| Life | A species seen for the first time, a herd, a forest giant | 12 (flora and fauna thread) |
| Builders' works | Ruins, rim-wall stairways, buried conduits, transit stations, breaches | 03, 10, 13, 28 |
| Sky events | An eclipse at a shadow-square edge, a storm on the arch, the far side lit at night | 02, 23 |
| Vistas | Generated viewpoints scored for what they show | Generator, see "density" below |

## Density: something worth reaching, always in view

Scale is the selling point and also the danger. On a great ring a sector is 10,000 km
across, and a walk across it takes 83 days (13). So the generator makes a rule:

- **From any point, at least one discovery is within about two minutes of walking**, and
  at least one notable thing is visible (on the horizon, on the arch, or in the sky).
- Every sector has a ranked list of notable features. The best ones are what a
  sector-only link (07) drops you in front of.
- Notability is a score computed by the generator (height, rarity, contrast with
  surroundings), so it needs no hand placement and stays the same for everyone.

## Progression without survival

Progress comes from discovery, and mostly unlocks movement:

- **Survey depth.** Early, the tool gives a name and a distance. Later upgrades (found
  in builders' sites) add material, age, what lives there and the builders' word for it.
- **Traversal.** A glider is found early (21). Later gear is found, not bought.
- **Travel network.** Each transit station you find adds a line to your map (13).
  This is the main long-term goal on a great ring.
- **The atlas.** A per-ring record: percentage of sectors visited, species seen,
  landmarks reached. A counter of how little of a ring anyone can see is part of the
  feeling of size.

## Modes

- **Explore** (the first release): no needs, no death, travel by address allowed.
- **Survival** (later, 27): the same loop, plus needs and hazards; travel by address
  limited to places you have reached.
- Both run on the same world and the same sim; a mode is a world setting.

## What the step 3 prototype needs

Walk, look, and the survey pointer with a distance readout on terrain and on the arch.
Nothing else from this section. It is the cheapest way to test whether the loop is
fun at all.

## Consequences for other sections

- **worldgen** must produce a notability score and a ranked list per sector.
- **sim** needs an atlas component and discovery events.
- **ui** needs the survey readout, waypoints, atlas and photo mode.
- **Multiplayer (22):** "first to discover" and player-given names are moderation
  questions, see C2.

## Open choices

**C1. What is the main reward in explore mode?**
- (a) Nothing formal: a pure sandbox, the view is the reward.
- (b) **Survey and travel:** the atlas, survey upgrades and the transit network.
  *Recommended:* gives a reason to travel without adding combat or an economy, and it
  carries straight into survival.
- (c) A light story chase: follow builder fragments from site to site (28).

**C2. Can players name what they discover?**
- (a) No: everything uses generated names.
- (b) **Private names:** your names show only to you (and in your own saved worlds).
  *Recommended:* the personal touch without any moderation work.
- (c) Shared names, first finder wins, with moderation (22).

**C3. Photo mode at launch or later?** Recommended at launch: cheap, and it is how
the game spreads, because every picture is a link.

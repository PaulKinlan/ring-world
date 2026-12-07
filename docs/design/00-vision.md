# 00. Vision

## What we are making

A high quality 3D browser game in which you walk on the inner surface of a ringworld.
The first thing it must deliver is the feeling of scale: ground that rises ahead of you
and becomes an arch across the sky, a star that hangs where it has no business hanging,
and night arriving as a hard-edged shadow sweeping across the land.

Every ring is procedurally generated and unique, with real variety inside a single ring.
Rings sit in a universe of many rings.

## Goals, in order

1. **Walkable grandeur.** Stand, walk, look up. This is the whole of the first release.
2. **Variety.** Different regions of one ring feel different. Different rings feel different.
3. **Extensible.** New biomes, creatures, items and systems are added as data and modules,
   not by rewriting the core.
4. **Shareable.** A place has an address. Later, people join the same world.

## Later, and designed for now

- **Survival:** needs, crafting, building, hazards.
- **Multiplayer:** several people in the same ring, seeing the same world and each other's changes.
- **Travel:** leaving the ring surface, and travelling to other rings.

## Not goals for now

- Combat, story, quests, economy.
- Mobile and VR (not ruled out; not designed for yet).
- A WebGL fallback. The tech is WebGPU.

## Design pillars

- **The sky is the map.** The arch overhead is the same world you are standing on. You
  can see weather, oceans and nightfall on land a million kilometres away.
- **Plausible, then beautiful.** Start from the physics. Where physics makes a dull
  picture (haze hiding everything, the arch too thin to see), art-direct, and say so in the doc.
- **Built by someone.** A ring is an artefact. Its terrain can show intent, repair,
  neglect and damage, which is a source of variety a natural planet does not have.

## Originality

Larry Niven's *Ringworld* is the reference for the physical idea (a ring around a star
with shadow squares for night). The game will not reuse its names, places, species or
story. Terms such as "shadow squares" in this doc are working labels.

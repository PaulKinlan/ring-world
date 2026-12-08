# Concept sketch: a ring's tree of life

An interactive sketch of how a ring grows its living things from its name, following
`docs/design/12-living-world.md`. Type a ring name, pick a star, set gravity,
strangeness and age, and the whole tree of life (kingdoms, lineages, species) is
regenerated. Pick any species to see it alive beside a 1.8 m person for scale.

- **Open:** `index.html` in any modern browser. One file, Canvas 2D, no build. Fonts
  load from Google Fonts and fall back to system fonts offline.
- **Made by:** Claude (Opus 5.5), 2026-12-08, written by hand. No external assets.
- **Stills:** `stills/` holds frames rendered from the sketch with headless Chromium.
- **Published:** as an artifact, https://claude.ai/artifact/Dy1oDcTxVKs8sszQVAUX7i

## What it shows

1. **One seed.** The ring's name is hashed (FNV-1a) into a seed. Each kingdom,
   lineage and species gets its own seed from its path, so adding species (older
   rings) does not reshuffle the existing ones.
2. **Kingdoms and lineages.** Rooted light-eaters and movers always; a third kingdom
   of sky drifters on stranger rings. Each lineage has a body plan and 16 genes.
3. **Species.** Lineage genes plus a mutation (larger on stranger rings), a habitat
   and a role. Relatives share a look.
4. **Environment.** Plant colour follows the star (greens and teals under yellow,
   golds under orange, dark purples and glowing bulbs under a red dwarf, reds under
   white, two families of colour under a binary). Plant height scales as g^-1/3;
   walkers get shorter, thicker legs in high gravity; fliers and drifters grow larger
   in low gravity.
5. **Shape and motion.** Plants: recursive branching, curling fronds, lantern stalks,
   tiered spires, with a "grow it again" animation. Creatures: a segmented spine with
   a radius profile, legs placed by a step cycle and two-bone inverse kinematics
   ("show skeleton"), undulating swimmers, flapping fliers, swaying drifters.

## Limits

A sketch, not the generator. It uses the browser's floating point maths and
`Math.sin`, so it is not bit-for-bit reproducible across machines as the real
generator must be (decision 0013). Creature bodies are circles; real skins would be
smooth meshes. No ecology simulation is shown.

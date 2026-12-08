# Concept sketch 03: under the ground

An interactive, animated sketch of a cave between the surface and the ring's foundation.

- **Open:** `index.html` in any browser with WebGL 2. One file, no build, no dependencies.
- **Made by:** Claude (Fable 5.2), 2026-12-08. A hand-written ray-marched fragment shader. No external assets.
- **Stills:** `stills/` holds reference frames rendered from the sketch.

## What it is for

A first look at underground mood for the cave design in `docs/design/16-caves-and-underground.md`:
how caves can carry the colour of the province above them, how they are lit, and what
reaching the foundation looks like.

## Themes

- **Root halls:** glowing teal and violet growth and still pools, under the Glow fen and the Redwold.
- **Ember tubes:** dark rock over a running glow.
- **Blue hollows:** ice lit by daylight coming through it.
- **Crystal undercroft:** the foundation as a floor of dark metal with lit seams, and a starwell, a window onto the stars under the ring.

## Controls

Cave theme, drift on or off, turn around, torch on or off. Drag to look, scroll to zoom,
or focus the picture and use the arrow keys and plus and minus.

## What is from the design and what is not

From the design: caves sit above the foundation, the foundation is a flat unbreakable
floor, sinkholes join caves to the surface.

Art-directed: the cave shape (noise, not world generation), the growth, colours, pools
and the starwell.

## What it showed

1. **Caves can be the most colourful places in the game,** because every light source is chosen.
2. **Turning the torch off is the better picture** wherever something glows. Light as a resource has a look as well as a rule.
3. **The foundation reads instantly as made, not grown.** A flat floor and straight seams after all that rock is a strong moment.
4. **A flat floor matters.** The first version was a round tube and read as a pipe, not a cave.

## Known limits

Checked only in headless Chrome with software rendering; renders at 70% resolution.
The glowing growth is flat patches, and sinkhole light is a simple beam.

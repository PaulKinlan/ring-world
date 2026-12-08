# 10. Digging and building

Requirement from Paul (decision `2026-12-07-digging-and-building`): players can dig,
and can create new structures. This settles open decision D4 and replaces the earlier
"height field only" recommendation.

Status of the approach below: **proposed**.

## The tension

Vast views want the cheapest possible terrain: a height field, one number per point.
Digging wants a volume: something that can have holes, tunnels and overhangs. A full
volume for a world of millions of Earths is impossible, and not needed.

## Approach: height field far away, volume where it matters

1. **The generated world is still a height field** (plus placed caves and ruins). This
   is what the arch, the far terrain and untouched near terrain are drawn from.
2. **Near the player, terrain is a volume.** In a radius of a few hundred metres the
   ground is represented as a density field built from the height field, and meshed
   into smooth terrain. It looks identical to the height field until someone changes it.
3. **Digging and filling edit the volume.** Edits are stored as sparse changes per
   chunk, on top of the generated world. This is the "seed plus changes" rule from 05,
   so edits save, sync in multiplayer, and cost nothing where nobody has dug.
4. **Edited chunks stay volumes; untouched chunks never become one.** Far away, an
   edited area is drawn from a simplified mesh of its volume, so a large excavation or
   earthwork is still visible from a distance.
5. **You can dig all the way down to the ring itself.** Decided by Paul: there is no
   artificial depth limit. Everything between the surface and the ring's own structure
   can be dug. The ring structure is the only thing that cannot. See "How deep" below.

Smooth terrain (as in No Man's Sky) is recommended over cubes (as in Minecraft): it
matches the height field at the boundary, and suits the look the project is after.

## How deep: down to the ring

The ring's structure is not a flat plate under deep rock. As in the classic design,
the foundation is itself sculpted: a mountain is a bulge in the foundation with rock
laid over it, a sea is a basin. So the ground between your feet and the ring is a skin
of varying thickness.

| Place | Typical depth to the ring structure |
| --- | --- |
| Plains and lowlands | 50 to 300 m |
| Sea beds | A few metres of sediment |
| Mountains | Up to 1 to 2 km of rock in places, thin on peaks and scoured slopes |
| Damaged or stripped land | Zero: the foundation is exposed |

Figures are proposals. What this gives:

- **A real bottom to reach.** Breaking through the last rock onto the ring's surface is
  a moment: a perfectly smooth, dark, unbreakable material, the same everywhere, and
  the first direct evidence of what the world is.
- **Layers on the way down.** Soil, subsoil, rock, then a builders' layer just above
  the foundation: buried conduits, drainage, machinery, sealed spaces. A reason to dig.
- **Bounded data.** Because the depth is finite and known from the generator, the
  volume under any place has a fixed maximum size. Deep digs only cost where someone digs.
- **Lore and later gameplay.** The foundation cannot be broken by players. Where it has
  been breached (see damage in 03), there is a hole into space with air draining out.

Deep shafts are tall, thin volumes of edits, which the sparse per-chunk storage
handles well. Chunks are three dimensional for edits, even though the generated world
is a height field.

Natural caves and other underground spaces in this layer are designed in 16.

## Reference: Donkey Kong Bananza

Paul named this game as the feel to aim for: everything can be destroyed, and it stays
fast. By Nintendo's own account it is built on voxels, but not drawn as stacked cubes:
the volume data is turned into smooth, detailed surfaces, and each piece of volume
knows its material (soft soil, hard rock, and so on), which decides how it breaks.
That is the same family as the approach above. What to take from it:

- **Materials in the volume.** Each bit of ground has a material with its own
  hardness, look, debris and sound. Digging sand differs from breaking rock.
- **Beautiful before it breaks.** The surface is detailed and art-directed, not a raw
  mesh of the volume. Detail is layered on top of the smooth shape.
- **Destruction as feedback.** Debris, dust, sound and camera response carry much of
  the feel, and are cosmetic, so they do not need to be synchronised or saved.
- **Bounded work per frame.** Remeshing is spread over frames and kept local to the
  change, so a big impact never causes a stall.

The difference in our case is scale: that game has authored levels of fixed size,
while a ring is unbounded. That is why the volume here exists only near players and
where edits have been made, with the height field everywhere else.

## Building structures

Structures are not terrain. They are objects placed in the world.

- **Parts:** a structure is made of modular parts (floors, walls, ramps, beams, doors,
  machines) that snap together. Each part is an entity in the simulation.
- **Part sets come from content data:** materials and styles vary by province and by
  the ring's builder culture, so what you can build looks like it belongs.
- **Stored the same way as edits:** placed parts are changes recorded against a chunk.
- **Blueprints:** a structure can be saved as a blueprint and placed again or shared.
  A blueprint can be shared by link, like a world address (07).
- **Terraforming for building:** flatten, raise and smooth tools use the same volume edits as digging.

## Consequences for other sections

- **Terrain interface (05):** all code asks the terrain service "what is at this
  point?" and "what does this ray hit?". It never reads the height field directly,
  because the answer may come from a volume.
- **Rendering (04):** adds a near-field volume mesher (in workers) and a seam-free
  join between volume chunks and height field tiles. The step 3 prototype does not
  need this, but its terrain code must sit behind the interface.
- **Addresses (07):** `/r/...` links always show the untouched generated ring. A world
  with edits is a saved world, `/w/<id>`, as already reserved.
- **Multiplayer (05):** edits and placed parts are the main things synchronised and
  stored per region.
- **Performance (08):** volume meshing gets its own budget and benchmark scenes.

## Open points

- The depth figures above, and whether generated caves exist in the rock before anyone digs.
- Do dug materials become resources (a survival question, later)?
- Can structures be large enough to see from across a small ring? If so they need far
  level of detail too.

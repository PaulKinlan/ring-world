# 16. Caves and the underground

Paul's direction (2026-12-08, decision `2026-12-08-caves.md`): the world needs caves and
similar underground features. This extends 10 (digging down to the ring's foundation).

## Where caves live

Between the surface and the foundation there is up to two kilometres of soil and rock
(10). Caves are natural empty space in that layer. The foundation is always the bottom:
no cave goes through it, and players cannot dig through it.

## Kinds of underground space

| Kind | What it is | Where |
| --- | --- | --- |
| Tunnels | Long winding passages | Anywhere with enough depth |
| Caverns | Large halls, some with their own pools and growth | Deep soil, under mountains |
| Sinkholes | Vertical shafts that join caves to the surface and let light in | Flat and wet provinces |
| Themed caves | Root halls, ember tubes, ice hollows, sea caves, slot caves | Set by the province above (15) |
| Flooded caves | Passages below the local water level | Near seas and fens |
| The undercroft | Builder-made spaces on the foundation: conduits, drains, vaults | Everywhere, at the bottom |
| Starwells | Windows the builders left in the foundation, looking out at space under the ring | Rare landmarks |

The undercroft is where the fast-travel tubes proposed in 13 would run, so caves are
also one way players find the transit network.

## How they are generated

- **Same world function, one more dimension.** Near the player the ground is already an
  editable volume (10). Caves are carved from that volume by a seeded 3D function, so
  they are deterministic from the world address like everything else, need no storage,
  and are seamless across chunk borders for the reasons in 03.
- **Two generators.** Winding tunnels come from the meeting of two noise surfaces;
  caverns from a slow, large noise passing a threshold. Both are shaped by the province
  theme and squeezed to nothing near the surface and near the foundation, except where
  a sinkhole or a designed opening is placed.
- **Entrances are features, not accidents.** Far terrain is a height field and cannot
  show a hole. Cave mouths and sinkholes are placed as parent-owned features (03), so
  they exist at every level of detail: a dark mark from far away, a real opening up close.
- **Edits behave the same underground.** Digging into a cave, or building in one, is the
  same saved change as on the surface.

## Why caves are cheap, and where they are not

Underground, rock hides almost everything, so far less is drawn than on the surface.
The costs are elsewhere: generating volume instead of height (worldgen workers, 14),
lighting without a sky, and water that has to find its level. Budgets for these go in 08.

## Light and life

Caves are dark unless something lights them: a sinkhole, glowing growth, hot rock,
daylight through ice, the seams of the foundation, or what the player carries. This is
a strength for mood, and it makes light a resource in survival play. Cave life is part
of the living world (12): each ring's tree of life has underground branches.

## Concept sketch

`assets/concepts/under-the-ground/` shows four moods: root halls, ember tubes, blue
hollows, and a crystal undercroft with a starwell.

## Open points

- **C1.** How common. Rare landmark caves, or cave systems under most land. Proposal:
  common small caves, rare large systems, tuned per province.
- **C2.** Starwells: keep, and how rare.
- **C3.** Whether the undercroft is one connected network per ring. Tied to D11.
- **C4.** Whether cave water flows and fills, or is fixed at a level. Proposal: fixed
  level first.

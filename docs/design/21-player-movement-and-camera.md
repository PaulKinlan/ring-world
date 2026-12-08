# 21. Player movement and camera

Status: **proposal for Paul to edit.** Choices MV1 to MV4 are open.

How the player moves and sees, and how positions stay accurate a billion kilometres
from anywhere. The numbers here follow from 01 and 04.

## Camera

The view has one job above all: sell the scale. That favours first person, where the
ground at your feet and the arch overhead are in the same frame with nothing between
you and them.

- **First person by default.** Field of view adjustable (default 80 degrees
  horizontal, range 60 to 110). Head bob and camera sway are off by default and can be
  turned on (30).
- **Third person as a toggle** (MV1), useful for building, for gliding (where seeing the
  wing helps judge speed) and for photos. It needs a player model and animation, which
  the first prototype does not have.
- **Photo mode:** pause, free camera within about 50 m of the player, time-of-day and
  depth-of-field controls. The address in the picture is the player's position, not
  the free camera's.
- **Debug fly camera** (developer builds and explore mode): speed on a logarithmic
  scale from 1 m/s to 1,000 km/s, so one control covers a meadow and a great ring.
  This is the first movement the prototype gets, and the tool every agent uses to
  check terrain and the arch.

## Gravity and "down"

Down is away from the ring axis, constant in strength (the ring's `g`, from its spec
or a `g=` override, 07). Locally the world is a flat plane, and the controller treats
it so. Code never assumes `g` or the direction: it asks the ring interface (05 rule 6).

Different `g` changes how movement feels, and is a good source of variety between
rings. Jump height scales with `1/g`: a jump that rises 1 m at 1 g rises 2 m at 0.5 g
and takes longer.

Coriolis is ignored on foot (01). For gliding and anything fast it is applied, because
it is cheap and correct. The rule, for a ring spinning about its axis:

- Moving **along the spin direction** (round the ring) changes apparent weight: lighter
  going anti-spinward, heavier going spinward. No sideways push.
- Moving **up or down** gives a push along the spin direction.
- Moving **across the ring** (parallel to the axis) gives no Coriolis force at all.

In code this is `-2 * omega x v` with `omega` along the ring axis, not a hand-picked
direction. On a small ring a glider flying round the ring at 15 m/s weighs about 0.4%
more or less; on a great ring it is too small to matter.

## Moving

Built in this order. Each item is a separate task.

| Mode | Speed | Notes |
| --- | --- | --- |
| Walk | 1.4 m/s | Default |
| Run | 5 m/s | Hold or toggle (30) |
| Jump | about 1 m at 1 g | Scales with g |
| Mantle | | Climb onto ledges up to chest height automatically |
| Swim | 1 m/s | Surface swimming first; diving later |
| Glide | 10 to 25 m/s | Glide ratio about 10:1; rides rising air from weather (23). The signature traversal, see MV2 |
| Climb | 0.5 m/s | Free climbing on steep rock, see MV3 |
| Later | | Vehicles, a jet pack, ring transit (13), ships (29) |

The glider is the recommended signature move: ridges, cliffs and thermals let a player
cover tens of kilometres and see the land fall away below, and it needs no fuel or
economy. On a small ring it also lets you watch the ground curl up ahead.

### Character controller

- A kinematic capsule, not a rigid body. It moves by sweeping against the terrain
  service ("what does this shape hit?") and structures, so it works the same on the
  height field and on dug volumes (10).
- It runs in the **sim worker** at a fixed tick (60 Hz proposed). The render worker
  interpolates between ticks.
- For responsiveness, camera look is applied in the render worker straight from the
  input snapshot in shared memory (14, T3), and the player's own movement is
  predicted the same way the multiplayer client will predict it (22). So single player
  and multiplayer use one controller.
- Slopes over about 45 degrees cannot be walked up; they can be climbed if MV3 allows.
- Arriving by link, by respawn or by travel uses one **safe placement** function. If
  the link asks for a height (`alt`, 07) and the air there is clear, the player
  arrives at that height, falling or gliding. Otherwise it finds ground near the
  target that is not under water, not inside a structure or a dug hole, and not on a
  slope too steep to stand on.

## Precision far from the origin

The numbers: a great ring is about 9.6 x 10^11 m round.

| Format | Smallest step at 9.6 x 10^11 m | Smallest step at 4 km |
| --- | --- | --- |
| 32-bit float (GPU) | 65 km | 0.5 mm |
| 64-bit float (CPU, every JavaScript number) | 0.12 mm | far below anything visible |

So 64-bit is enough for the truth everywhere, and 32-bit is enough only near the
camera. The rules:

1. **Truth is 64-bit ring coordinates** `(s, u, h)` (04). JavaScript numbers are
   already 64-bit, so sim maths is precise with no extra work. Positions in shared
   buffers use `Float64Array`, never `Float32Array`.
2. **Storage and the network use chunk address plus local offset** (04): an integer
   chunk index and a 32-bit offset inside the chunk. That is exact and compact.
3. **The ring wraps.** `s` runs from 0 to the circumference and then starts again.
   Raw `s` values are never subtracted; all differences go through one `core`
   function that takes the short way round. Most wrap bugs come from skipping this.
4. **Floating origin for rendering.** The render worker keeps a local origin near the
   camera and moves it (rebases) whenever the camera is more than 1 km away. All GPU
   positions are relative to that origin, so they stay small and precise. Tiles are
   generated relative to their own corner, so a rebase only updates one offset per
   tile, not their vertices.
5. **The sky pass never uses big numbers on the GPU.** The ray-to-ring intersection
   for the arch is set up in 64-bit on the CPU each frame (camera angle round the
   ring, height, offset across) and the shader works in angles and ratios relative
   to the camera. Precision is tested with golden images at several points round a
   great ring, including just either side of `s = 0`.
6. **Physics runs in a local frame** around the player, rebased the same way, so
   contact maths never mixes tiny and huge numbers.
7. **Fast travel** (13) moves the origin with the traveller; at 1,000 km/s that is a
   rebase every frame, which is cheap because it is one offset per tile.

A golden test walks the controller across `s = 0` and checks nothing jumps.

## What the step 3 prototype needs

The debug fly camera, then walk, run and jump with the capsule controller, all with
the precision rules above from day one. Survey pointer from 20. No third person, no
glider yet.

## Open choices

**MV1. Camera.**
- (a) First person only.
- (b) **First person by default, third person as a toggle.** *Recommended:* first
  person sells scale, third person helps building, gliding and photos.
- (c) Third person by default.

**MV2. Signature traversal.**
- (a) **Glider.** *Recommended:* fits the pillars, needs no fuel, works with weather.
- (b) Jet pack: freer, but makes terrain matter less and needs a fuel system.
- (c) Climbing: very physical, but slow at ring scale.

**MV3. Climbing.**
- (a) Mantle only (ledges up to chest height).
- (b) **Free climbing on rock faces, with a stamina limit in survival.**
  *Recommended:* cliffs and rim walls become routes instead of barriers.
- (c) Climbing only with a tool found later.

**MV4. Fall damage in explore mode.** Recommended: none in explore mode, on in survival.

# 25. Audio design

Status: **proposal for Paul to edit.** Choices A1 to A3 are open. The technical base is
decided: sound is mixed and synthesised in an `AudioWorklet` (14, decision
`2026-12-08-workers-and-threads`).

## What sound has to do

1. **Make the size audible.** Vastness sounds like wind, distance and silence, not
   music. Far events arrive late: thunder from a storm 10 km away comes 30 seconds after
   the flash. Huge things are mostly silent: the shadow edge sweeping over the land
   makes no sound at all, and that is eerie in the right way.
2. **Say what the ground is.** Footsteps, digging and impacts follow the material
   (10): sand, rock, metal of the builders, the smooth foundation.
3. **Be a place, not a playlist.** Ambience comes from the world function (biome,
   weather, time of day, life nearby), so it changes as you walk and is different on
   every ring.

## Layers

| Layer | What | How |
| --- | --- | --- |
| Ambience bed | Wind, rain, water, insects and birds as a mass, distant surf | Mostly synthesised (wind and rain are noise shaped by the weather field, 23), plus short recorded grains mixed by rules |
| Spot sounds | A stream, a waterfall, a creature, a machine in a ruin | Positioned sources, started and stopped by the sim |
| Player | Footsteps, breath, glider wind, tools | Driven by material and speed |
| Creatures | Calls | Procedural per species, matching creatures being procedural first (decision `2026-12-08-creatures-procedural-first`); the flora and fauna work owns the details |
| Music | Sparse, see A1 | |
| UI | Clicks, survey readouts, discovery stings | Short, consistent, can be turned off separately |

## Space and distance

- **Delay:** sounds travel at the speed of sound in the local air (thin air at height
  is quieter).
- **Air absorption:** high frequencies fade with distance, so far thunder rumbles.
- **Simple occlusion:** a few rays to each loud source decide muffling; full
  acoustics are not attempted.
- **Spaces:** reverb is picked by surroundings: open plain (almost none), canyon
  (slapback echo), cave and dug tunnel, builders' halls (long, metallic), under water.
- **Panning:** see A2.

## Music

The ring is old and mostly empty (decision `2026-12-07-tone-varies-per-ring`), so
music should be rare and earned: on discoveries, at dawn after a long night, on the
first view of the arch from high ground. Between those, the world is the soundtrack.

## Threads and data flow

- **Audio thread (`AudioWorklet`):** voices, synthesis, mixing, effects. Never
  allocates, never waits.
- **Sim worker:** sends sound events (start, stop, one-shot) with positions.
- **Shared memory (where isolated):** listener position and continuous values (wind
  speed, rain, glider airspeed) are read each audio block, with no messages.
- **Decoding** happens in a worker with WebCodecs `AudioDecoder`, and decoded samples
  are handed over. Recorded material is small: grains, not long loops.
- **Start-up:** browsers only start audio after a user gesture, so the audio context
  starts on the first click or key press (31).
- **Budget:** a fixed number of voices per quality level (proposed 32 to 64), with
  the quietest stolen first. Audio underruns are reported to `obs` (14).

## Accessibility

Captions for important sounds (a creature approaching, thunder, a breach), a visual
direction indicator for them, mono output and separate volume sliders (30).

## Open choices

**A1. Music.**
- (a) None: the world only.
- (b) **Sparse authored pieces for key moments, plus a generative ambient layer
  seeded per ring.** *Recommended:* each ring sounds a little different, and the big
  moments still land.
- (c) Continuous adaptive score.

**A2. 3D panning.**
- (a) **Our own panning in the worklet, with a simple stereo and distance model
  first, adding head-related (HRTF) panning later.** *Recommended:* one audio path,
  in our control, cheap.
- (b) The browser's built-in `PannerNode` for spot sounds alongside the worklet: HRTF for
  free, but sound is split across two systems.

**A3. Recorded or synthesised.** Recommended: synthesise wind, rain, water, footsteps
and creature calls; record only short grains where synthesis sounds poor.

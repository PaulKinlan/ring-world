# 06. Open decisions

These are Paul's to make. Each has a recommendation so work can continue, but none is
locked. When one is decided it becomes a record in `../decisions/`.

## D1. Which ring does a new player see first: decided

A small ring (decision `2026-12-08-first-ring-is-small`). Paul chose by eye from the five M1
presets on 2026-12-08. The home page starts on a random small ring; named rings and "New
world" are unchanged. All classes stay in the game (0009).

## D2. Day and night: decided

All three schemes are in the game, generated per world (0007). Build order is shadow
squares first as the flagship, orbital second, artificial light with the first small
ring (0010). See 02.

## D3. How strictly do we follow physics: decided

"Plausible, then beautiful" (0011). Structure, motion and scale follow the formulas.
Air clarity, arch brightness and colour are art-directed, and each departure is written down.

## D4. Digging and building: decided

Players can dig and build structures (decision `2026-12-07-digging-and-building`).
Proposed approach in 10: height field far away, editable volume near the player,
modular building parts, the ring foundation as an undiggable floor.

## D5. Rendering engine: decided

Raw WebGPU is a hard requirement (Paul, 2026-12-09). Arcward keeps its own renderer for
everything, models included; no rendering engine is added (decision
`2026-12-09-own-renderer-for-models`, which follows 0012). On 2026-12-20 Paul accepted a narrow
fallback amendment (decision `2026-12-19-non-webgpu-mobile-fallback`, design 78): an in-house,
lazy-loaded raw WebGL2 mobile traversal fallback (`@arcward/render-webgl2`, 0 B on WebGPU boot,
still zero third-party rendering engines) for devices where WebGPU cannot obtain an adapter or
device.

## D6. Language for world generation: decided

TypeScript first, kept pure so it can be ported (0013).

## D7. Minimum hardware: decided

Laptops with integrated GPUs at reduced quality, desktop GPUs at full quality, mobile
later (decision `2026-12-07-minimum-hardware`). A first mobile slice (touch controls on a
powerful phone, best effort) was started on 2026-12-08: decision
`2026-12-08-mobile-first-slice`.

## D8. Tone and setting: decided

Varies per ring, generated like ring class. The first ring is old, failing and mostly
empty (decision `2026-12-07-tone-varies-per-ring`).

## D9. Name: decided

The game is called **Arcward** (decision `2026-12-07-name-arcward`). Checks and the
shortlist are in 11. A trademark register search is still to do before public launch.

## D10. URL details and keeping links working: decided

Named sectors (`/r/amber-hollow/tavu-mirel/4821.3,-112.8`), and links keep working
once the game is public (0008). See 07.

## D11. Fast travel across a ring

Options and numbers are in 13. To decide: whether long trips are instant or a short
compressed ride, and whether the transit network is found and repaired or always available.

**Recommendation:** an under-floor tube network with a compressed ride, discovered by
exploring and digging, plus unrestricted travel by address in an explore mode.

## Game systems sections (20 to 32): open choices

Each of these sections ends with its own open choices, each with a recommendation.
Highest impact first:

- **20 core loop:** CL1 main reward in explore mode (decided: survey atlas and travel unlocks), CL2 naming discoveries, CL3 photo mode.
- **21 movement and camera:** MV1 camera (decided: first person only), MV2 signature traversal (decided: glider), MV3 climbing, MV4 fall damage.
- **22 multiplayer:** MP1 shape of shared worlds (decided: one public world per ring), MP2 communication, MP3 players per region, MP4 hosting, MP5 address (decided: `/r/` untouched, shared world at `/w/<ring>/...`).
- **23 weather and water:** W1 how dynamic (decided: function of place and time), W2 player-changed water, W3 danger in explore mode.
- **24 streaming:** SL1 disk cache, SL2 fast travel loading.
- **25 audio:** A1 music, A2 3D panning, A3 recorded or synthesised.
- **26 input:** I1 touch, I2 gamepad in the first prototype (decided: yes, in M1).
- **27 survival:** S1 tone, S2 rest, S3 death, S4 transit repair, S5 modes in a shared world.
- **28 lore:** LO1 authored story, LO2 living people, LO3 script as progression.
- **29 leaving the ring:** LR1 travel between rings, LR2 free flight, LR3 first time off the ring.
- **30 accessibility:** AC1 target standard.
- **31 onboarding:** O1 opening (decided: straight onto the ground), O3 hints on shared links.
- **32 telemetry privacy:** TP1 ring names, TP2 country, TP3 default (decided: on, with notice and off switch).
- **35 water:** WA1 rivers (decided: rivers first), WA2 player-changed water (decided: shared fill, local splash), WA3 dams (decided: not at first, regional later), WA4 (decided: visible rim cascades), WA5 river levels and weather.

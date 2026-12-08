# 06. Open decisions

These are Paul's to make. Each has a recommendation so work can continue, but none is
locked. When one is decided it becomes a record in `../decisions/`.

## D1. Which ring does a new player see first: deferred on purpose

All classes are in the game (0009). Paul will choose the first impression by eye in the
step 3 prototype (decision `2026-12-07-first-ring-by-eye`). Concept sketch 01 in
`assets/concepts/sky-from-the-ground/` is the first input.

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

## D5. Rendering engine: prototype decided, engine still to choose

The step 3 prototype is built on raw WebGPU (0012). The engine is chosen after it.
Leaning towards Three.js as the host for models, animation and UI, with sky and terrain
as our own shaders. Babylon.js and staying fully custom remain possible.

## D6. Language for world generation: decided

TypeScript first, kept pure so it can be ported (0013).

## D7. Minimum hardware: decided

Laptops with integrated GPUs at reduced quality, desktop GPUs at full quality, mobile
later (decision `2026-12-07-minimum-hardware`).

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

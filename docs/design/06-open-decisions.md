# 06. Open decisions

These are Paul's to make. Each has a recommendation so work can continue, but none is
locked. When one is decided it becomes a record in `../decisions/`.

## D1. How big is the flagship ring?

| Option | Result |
| --- | --- |
| True great ring (Niven scale) | Vast beyond grasp. Ground looks flat; arch is a clean thin ribbon. |
| Small ring (Halo scale) | Ground curls up in view; geography visible overhead. Walkable all the way round. |
| Tuned ring | Sizes chosen for the picture: flat underfoot, wide detailed arch, tens of Earths. Cannot hold a star inside. |
| All of them, as ring classes | The universe contains each kind. One is picked as the first you see. |

**Recommendation:** all of them as ring classes, since the engine is parameterised
anyway. Decide the flagship by eye in the step 3 prototype, which should offer at least
three presets. See 01.

## D2. Day and night: build order

Decided (0007): shadow squares (A), orbital (B) and artificial light (C) are all in the
game, generated per world. See 02.

What remains open is the order of building and which a new player sees first.

**Recommendation:** A and B in the step 3 prototype, since A is the most distinctive and
B is the cheapest. C follows with the first small ring.

## D3. How strictly do we follow physics?

**Recommendation:** "plausible, then beautiful". Structure, motion and scale follow the
formulas. Air clarity, arch brightness and colour are art-directed, and each departure
is written down.

## D4. Can the ground be changed, and how deeply?

| Option | Result |
| --- | --- |
| Height field only | Best for vast views and performance. No caves or overhangs. Digging lowers the surface. |
| Height field plus placed structures | As above, with caves, arches and ruins added as separate pieces. |
| Full volume (voxels) near the player | Free digging and caves. Much more expensive; harder to keep distant views consistent. |

**Recommendation:** height field plus placed structures, with terrain behind an
interface so a volume representation can be added near the player later if survival
needs it. This matters most for the survival phase, so Paul's sense of how important
digging and caves are would help now.

## D5. Rendering engine

| Option | Result |
| --- | --- |
| Three.js with its WebGPU renderer | Large ecosystem, model loading and tooling for free. Custom sky and terrain as our own shaders. Some fighting the framework at this scale. |
| Babylon.js | Fuller game engine features built in. Heavier. Same custom work for sky and terrain. |
| Small custom WebGPU renderer | Full control and smallest size. We write everything, including model loading and animation, later. |

**Recommendation:** build the step 3 prototype on raw WebGPU (it is mostly two custom
shaders and needs no engine), then decide. Leaning towards Three.js as the host for
models, animation and UI once the game needs them.

## D6. Language for world generation

TypeScript, or Rust compiled to WebAssembly.

**Recommendation:** TypeScript first, kept pure so it can be ported if profiling says so.

## D7. Minimum hardware

**Recommendation:** laptops with integrated GPUs at reduced quality; desktop GPUs for
full quality; no mobile target yet. WebGPU only, no WebGL fallback.

## D8. Tone and setting

Is the ring abandoned, inhabited, or failing? Is it lonely and quiet, or busy? Who
built it? This drives step 2 (visual direction) more than step 1.

**Recommendation:** an old ring, partly failing, mostly empty of its builders, so that
ruins, damage and mystery supply variety and later survival pressure. To be explored
with concept art in step 2.

## D9. Names

"Ring World" is a working title very close to Niven's. A distinct name, and our own
terms for shadow squares and the rest, should be chosen before anything is public.

## D10. URL details and keeping links working

The URL scheme is proposed in 07. Two things to decide:

1. **Place names or numbers.** Sectors named with two generated words
   (`/r/amber-hollow/tavu-mirel/4821.3,-112.8`), or plain coordinates
   (`/r/amber-hollow/@604214821.3,-112.8`). **Recommendation:** named sectors; they are
   shorter, sayable, and give places an identity.
2. **Promise that links never break.** Once public, every released generator version
   must be kept loadable for ever. **Recommendation:** make the promise at public
   release, not before, and keep the generator small and pure so old versions are cheap
   to carry.

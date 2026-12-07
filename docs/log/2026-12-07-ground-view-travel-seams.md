# 2026-12-07: concept sketch 02, fast travel, seamless stitching (Claude, Fable 5.2)

- Paul asked for a sketch of the world seen from the floor. Built `assets/concepts/world-from-the-ground/`: sketch 01's sky plus a ray-marched placeholder terrain, six province themes, water and builder towers. Findings in its README.
- Finding worth keeping: CPU (64-bit) and GPU (32-bit) noise disagreed, putting the camera on the wrong ground. Fixed in the sketch with 32-bit maths in JavaScript. Supports the rule that gameplay terrain is generated in one place.
- Paul said the great ring will need quick transport across it. Added `docs/design/12-fast-travel.md` (numbers and options) and open decision D11.
- Paul asked how generation stitches into one seamless ring. Added "One seamless ring" to `03-procedural-generation.md`. Wrapping uses a periodic cell lattice (circumference is a whole number of cells), not noise sampled on a circle.
- Checked sketch 02 only in headless Chrome with software rendering. Real GPU frame rate untested.

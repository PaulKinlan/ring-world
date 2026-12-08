# 2026-12-07: concept sketch 02, fast travel, seamless stitching (Claude, Fable 5.2)

- Paul asked for a sketch of the world seen from the floor. Built `assets/concepts/world-from-the-ground/`: sketch 01's sky plus a ray-marched placeholder terrain, six province themes, water and builder towers. Findings in its README.
- Finding worth keeping: CPU (64-bit) and GPU (32-bit) noise disagreed, putting the camera on the wrong ground. Fixed in the sketch with 32-bit maths in JavaScript. Supports the rule that gameplay terrain is generated in one place.
- Paul said the great ring will need quick transport across it. Added `docs/design/13-fast-travel.md` (numbers and options) and open decision D11.
- Paul asked how generation stitches into one seamless ring. Added "One seamless ring" to `03-procedural-generation.md`. Wrapping uses a periodic cell lattice (circumference is a whole number of cells), not noise sampled on a circle.
- Checked sketch 02 only in headless Chrome with software rendering. Real GPU frame rate untested.
- Automated review on PR 5 raised six points, all real, all fixed in sketch 02 (two also in sketch 01's shader): blend edges written in the defined order, terrain height continuous as detail fades with distance, towers placed ahead of the starting point, ground no longer sunlit when the far side of the ring hides the star, keyboard focus kept on the buttons, arrow keys and plus/minus on the picture. Stills re-rendered.
- New finding from the star fix: on wide rings the orbiting star sets behind the arch, not the horizon (tuned ring: below about 13 degrees). Recorded in the sketch 02 README.

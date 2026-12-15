---
id: fauna-contact-motion
title: "Ground the new animals with weight transfer, planted feet and folding wings"
milestone: M4
wave: 53
package: packages/render
owns:
  - packages/render/src/fauna/fauna.wgsl
  - packages/render/src/fauna/*motion*
  - packages/render/src/fauna/pass.browser.test.ts
depends_on: [fauna-native-anatomy]
critical_path: false
size: M
design: [72-spore-procedural-uniqueness-and-world-experiences.md]
---

## Goal

Keep animals convincing as they move past the camera. Start with the reed grazer changing from idle to walk and stopping on an incline.

## Consumes

Use the reviewed modular joints and the existing instance gait, heading, velocity and animation phase in src/fauna/batch.ts and fauna.wgsl. Inspect live grounding in packages/worldgen/src/fauna/place.ts.

## Produces

Phase-continuous vertex motion for existing poses and browser regression scenes for stationary, moving and turning animals.

## Steps

1. Record stance and swing reference frames. Hold the support foot during stance, move pelvis and shoulders over it, flex the hock before lift, and soften the landing. Keep head and tail movement subordinate to body mass.
2. Separate digging forelimb recovery and wing folding from walk motion using existing plan signals. Do not invent gameplay states. Bound the motion to existing culling volumes and keep animation continuous across LOD changes.
3. Quantify foot drift over a full stride on a plane and capture gentle slopes. If ground data cannot represent a slope, document the missing input and file a narrow contract follow-up rather than adding per-animal CPU raycasts.

## Definition of done

- [ ] Record fixed-camera clips for idle, acceleration, walk, stop and turn at 30 and 60 fps. Check reduced motion and pausing. Show measured support-foot drift before and after, with no visible sliding on level ground.
- [ ] Run a dense herd comparison on Low and High. No new per-frame allocations, full-screen pass or extra draw per animal.
- [ ] Verify the opt-in path on the deployed skeleton and confirm unchanged behaviour with it off. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

No pathfinding, AI behaviour, new animation library or worldgen changes.

## Needs a real GPU

Record browser, adapter, resolution, quality tier, camera, flags and comparative timing on hardware. Link captures outside Git per #5306. Label missing hardware checks explicitly with needs-gpu-check and state what is pending. Software captures can establish composition only.

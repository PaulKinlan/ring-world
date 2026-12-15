---
id: ridge-discovery-review
title: "Validate the complete ridge walk across climates, quality tiers and revisits"
milestone: M4
wave: 56
package: tools/bench
owns:
  - tools/bench/gpu-checks/ridge-discovery*
depends_on: [fauna-contact-motion, sky-valley-climates, water-house-encounter]
critical_path: true
size: M
design: [04-rendering.md]
---

## Goal

Decide if the location gives players a reason to explore before multiplying it across the ring. Assess the scene as a whole, including quiet wilderness around the landmark.

## Consumes

Use the agreed replay fixtures, the water-house encounter, seeded animals and climate controls. Compare against tools/bench/visual/baselines/hardware and the current frame budgets. Coordinate with #5375.

## Produces

A reproducible review route, opt-in capture script and evidence table with a ship, revise or hold recommendation. This task does not switch defaults.

## Steps

1. Compare three seeded approaches at dawn, noon and dusk on Low and High. Include a control without the site and one ordinary wilderness view. Record all URLs, exact lighting clock and active flags. Test standing, walking and fast flight.
2. Follow tower → approach → grazer → entrance → repair → return after reload. First run with prompts hidden, then with accessibility and normal guidance. Record destination recognition, footing, occlusion, LOD pops, audio and feedback. Distinguish synthetic fixtures from live shots.
3. Recruit five first-time players when available. Record how many identify the destination within ten seconds and whether they understand what changed. Do not manufacture a human result. Provide a replay script if recruitment remains outstanding.

## Definition of done

- [ ] Proposed target is at least four of five unaided recognitions. Compare bare startup bytes, eager requests, GPU p50/p95, draw calls and memory with the control. Include a mobile check and explicit hardware/software labels.
- [ ] Require no bare-start growth or new eager requests and no regression beyond documented frame budgets. File specific failures with scene, evidence and owner. Separate technical readiness from missing human evidence.
- [ ] Verify the opt-in path on the deployed skeleton and confirm unchanged behaviour with it off. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

No unreviewed golden changes, mass rollout, or substitution of solo evidence for shared proof.

## Needs a real GPU

Record browser, adapter, resolution, quality tier, camera, flags and comparative timing on hardware. Link captures outside Git per #5306. Label missing hardware checks explicitly with needs-gpu-check and state what is pending. Software captures can establish composition only.

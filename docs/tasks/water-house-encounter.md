---
id: water-house-encounter
title: "Make the water house discoverable, repairable and worth revisiting in Explore"
milestone: M4
wave: 55
package: apps/web
owns:
  - apps/web/src/ring-repairs/water-house*
  - apps/web/src/ring-repairs/boot.ts
  - apps/web/src/ring-repairs/*browser.test.ts
depends_on: [water-house-render]
critical_path: true
size: M
design: [55-repairs-you-can-see-from-anywhere.md]
---

## Goal

Deliver one playable solo sequence. See a tower, follow a dry channel, inspect the blocked inlet, do the existing repair and return later to find water still running. A first-time player should be able to do this without a checklist.

## Consumes

Use createRingRepairsController, repairSegmentIndices, checkSiteProximity and the reviewed render path. Read apps/web/src/experiences/field-guide-bridge.ts and #6475. Use current discovery and repair state as the sole source of truth.

## Produces

An opt-in water-house encounter, replay link, nonvisual text equivalent and browser tests that verify the saved result. Document the path to the first interaction from a fresh profile.

## Steps

1. Test approaching, leaving early and returning. Let the landmark do the prompting. A scan explains the obstruction and the existing repair action. Offer keyboard and touch access, readable focus and a reduced-motion route without steering the camera.
2. On valid completion, transition the existing scene once and play one quiet cue through the existing audio path. Preserve the underlying repair effect. Handle duplicate events, denied storage and switching rings. A preview clock must never mark a repair complete.
3. Verify collision and walkability at the door. If the site is decorative, keep interactions outside at a reachable threshold. Block the feature on /w/ until authority is validated. Run an unaided discovery trial and log actual observations.

## Definition of done

- [ ] Browser tests cover distance rejection, interruption, completion, repeated events, reload, other ring and flag-off. A returning player can identify the difference from the path. No duplicate discovery toast or extra HUD on bare /.
- [ ] Proposed usability target is four of five first-time players indicating the destination within ten seconds without hints. Report sample size honestly. Supply a preview URL and route for outstanding human checks.
- [ ] Verify the opt-in path on the deployed skeleton and confirm unchanged behaviour with it off. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

No new survival requirement, forced tutorial, automatic player steering, local writes presented as shared state, or simulated hydrology.

## Needs a real GPU

Record browser, adapter, resolution, quality tier, camera, flags and comparative timing on hardware. Link captures outside Git per #5306. Label missing hardware checks explicitly with needs-gpu-check and state what is pending. Software captures can establish composition only.

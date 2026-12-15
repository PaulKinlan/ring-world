---
id: water-house-render
title: "Render the water house at the verified fault with an intact and a repaired state"
milestone: M4
wave: 54
package: packages/render
owns:
  - packages/render/src/hero-landmarks/water-house*
  - packages/render/src/hero-landmarks/pass.ts
  - packages/render/src/hero-landmarks/pass*.test.ts
depends_on: [ridge-skyline, water-house-site]
critical_path: true
size: M
design: [55-repairs-you-can-see-from-anywhere.md]
---

## Goal

Turn the reviewed workbench scene into an opt-in in-world site tied to a real fault. The same structure must appear from the ridge and on arrival.

## Consumes

Read the selected fault table, ridge scene builder, hero-landmarks/pass.ts, building/pass.ts and existing repaired artificial segment state. Check actual worker data flow before adding an input.

## Produces

A bounded, gated render path for the primary fixture. Document the exact flag and how the web controller selects the site, switches repair state and disposes it.

## Steps

1. Start with tests for flag-off, wrong ring, missing terrain and a ring swap. Reuse existing pass registration and static GPU buffers. If no suitable state reaches render, split the smallest additive contract and bridge before enabling it.
2. Anchor the compound to the verified footprint and keep the route passable. Use a blocked inlet and dry stain before repair. After repair, open one shutter and show a thin reflective runnel confined to the existing channel.
3. Match existing light, fog, occlusion and Low tier. Leave simulation water unchanged. Recreate the same scene after device loss. Exclude player-owned builds from site state.

## Definition of done

- [ ] Capture walking in from 1 km and show both states from the three agreed cameras. Test flag disabled, pristine ring, stale state, reload, device recovery and ordinary land away from the site.
- [ ] Report incremental memory, draw calls and p95 GPU time. No full-resolution secondary water pass, per-frame geometry rebuild or eager startup request.
- [ ] Verify the opt-in path on the deployed skeleton and confirm unchanged behaviour with it off. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

No new network protocol, persistent IDs, gameplay rewards or shared-world activation.

## Needs a real GPU

Record browser, adapter, resolution, quality tier, camera, flags and comparative timing on hardware. Link captures outside Git per #5306. Label missing hardware checks explicitly with needs-gpu-check and state what is pending. Software captures can establish composition only.

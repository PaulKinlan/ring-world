# Ridge approach (#6496)

Codex render. Draft #6575. Local workbench only, with no new gameplay flag,
pass discovery, global spawn density, content ID, or live landmark changes.
Depends on #6518 for the regional version of the water house. The current
comparison uses the shared hamlet fixture. Recheck after integration.

## Reproduce

Run `pnpm wb render` and open
`/wb/render/ridge.html?site=bench&size=pad&camera=channel&quality=low&light=0.36&hud=0`.
Use the documented local workbench review route in docs/ops/cloudflare.md.
Remove hud=0 to select saved views. The site parameter accepts bench or slope.
The size parameter selects the experimental monument or pad variant.

The tuned ring uses syntheticHeightAt at 1 m spacing for both foundations.
The level bench is centred at s=35 m, u=40 m. The second camera set uses
u=−20 m on a side slope. The first shot is a telephoto inspection from
1 km. The small fork has a narrower lens. At 200 m, the camera looks
diagonally down the dry channel. A fixed eye height at the camera hid the
house behind a rise in the first trial. The new eye height clears all terrain
samples on that line. The final camera is approximately 5 m from the lintel.

The initial 57 m monument needs a separate footprint. The pad option instead
bakes a 12 m crown above the high point and bounds every vertex within the
24 m square used in #6497. This avoids the shader's 0.25 scale clamp.
The site scanner checked a central target. The tower here stands 8 m behind
and 7 m to one side. #6498 must validate that offset against live terrain,
the fault and approach before placing it. These views do not verify sill-weir.

## Evidence

Chromium 156 on Linux, SwiftShader Vulkan, 768×432. Compared bench Low
and slope High with morning (0.36) and evening (0.69) ridge light, HUD
hidden, plus both approach distances in morning light. The gap remains
open and the door and channel are visible. The pre-existing wall seams
tracked by #6514 are still visible at the doorway.

`cd packages/render && pnpm exec vitest run src/hero-landmarks/ridge-survey.test.ts`
passed six tests. All four survey variants measured 1,856 vertices,
1,408 triangles, 76,288 bytes of geometry and one indexed tower draw.
The workbench reuses the private landmark atlas capacity, existing shader
and fade bands. The mesh stays fixed across distances. Its per-frame upload
is one 64-byte instance. The existing BuildingPass fades the house before
800 m. No workbench assets are requested by the game.

The captures establish composition only. Hardware timings, frame spikes,
continuous traversal and full resolution still require needs-gpu-check.

The gallery integration in #6582 adds this page to the M3–M4 group. The
gallery parity checks and all six survey tests passed. The focused Chromium
test in ridge.browser.test.ts passed at 320×180 Low. It compares a 1 km view
with the same view behind opaque depth, checks both fins and verifies the
upper gap stays clear. The pass remains exclusive to the workbench.

# 2026-12-13 — `feat-w43-smooth-artifacts-and-landmarks` (#5856)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-5856-smooth-artifacts-and-landmarks`
- **Issue:** `#5856` (Wave 43-B2)

## Plan & Baseline

1. Upgrade `packages/render/src/artifacts/types.ts` procedural artifact mesh (part `0` hull, part `1` chime/crown tubes, part `2` collar/lip) from 6-sided flat frustums to 16–20-segment smooth Bézier-lathed profiles with indexed shared vertices, angle-weighted smooth normals across curved surfaces, and sharp intentional creases across horizontal rim/shoulder lips.
2. Upgrade `packages/render/src/hero-landmarks/meshes.ts` Builder Obelisk Monolith, Transit Portal Arch, and Waypoint Beacon Spire to indexed smooth-shaded / chamfered-bevel geometry (fluted beveled monolith shafts, smooth 24-segment arch aperture, curved lantern dome) preserving outward CW winding, `-2.0 m` ground embed, `< 128 KiB` static + instance VRAM budget, and Metal 3 pass budgets.

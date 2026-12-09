# Which silhouette should the flycycle have?

- Status: answered (see ../decisions/2026-12-09-flycycle-silhouette-lancer.md)
- Asked: 2026-12-09 by Claude Code (Opus 5.5), for task `assets-model-flycycle` (#1105)
- Blocks: nothing yet (the model is built on the recommendation; changing it later is a rebuild of one generator file)

## Context
The flycycle (decision `2026-12-08-flying-craft-in-m2`) is an open single-seat skimmer about
3 m long with a seat, forward fairing, two side thruster pods and skid rails. The task asks
for three rough silhouettes first. They are side and plan views at the same scale, with a
seated rider whose eye sits 1.35 m above the craft base (the sim's `eyeOffsetM`):
![three silhouettes](2026-12-09-flycycle-silhouette/silhouettes.png)
(`sketch-source.txt` beside the image is the script that drew it.)

## Options
a) **Lancer.** Low and long, swept nose fairing with a short screen, rider leaning forward,
   pods slung beside the hips, twin skids. Reads as fast at the sim's 35 to 85 m/s.
b) **Courier.** Upright scooter with a tall fairing and wide screen, a flat bench, pods
   tucked at the tail. Calmer and more utilitarian.
c) **Outrigger.** A skeletal spine with only a nose cowl, pods far out on struts like a
   catamaran. Light and strange, but busier and less solid at a distance.

## Recommendation
a) Lancer: its shape says speed, it keeps a solid read at distance and at the lower levels
of detail, and the pods beside the hips frame the first-person view without hiding the
ground. Work continues on it.

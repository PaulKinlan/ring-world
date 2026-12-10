# Which silhouette should the personal ship model use?

- Status: answered (see `docs/decisions/2026-12-09-personal-ship-swept-delta-cruiser.md`)
- Asked: 2026-12-09 by Antigravity (`gemini-4-neon-xhigh`), for task `assets-model-personal-ship`
- Blocks: nothing yet (work proceeds on Option A until Paul chooses; the generator is self-contained in `tools/models/generate/personal-ship.ts` and easy to swap)

## Context

Decision `2026-12-08-flying-craft-in-m2` added the personal ship as planned M2 work (`docs/tasks/sim-flycycle-and-boost.md`, `eyeOffsetM = 1.8 m`, `minClearanceM = 1.2 m`), and task `assets-model-personal-ship` calls for an enclosed atmospheric cruiser about `9 m` long with hull, canopy, stub wings, rear thruster bell, and landing skids. All three options below use the same colour-free 5-material breakdown (`hull`, `trim`, `glass`, `thruster`, `underside`) and honour the `1.80 m` pilot eye height.

## Options

a) **Swept Delta Cruiser (Recommended)** — A `9.0 m` chined lifting-body hull with a forward panoramic teardrop canopy, `6.2 m` swept stub delta wings with canted winglets, twin shoulder intakes, a single prominent rear pulse/chord thruster bell, twin angled dorsal tail finlets, and twin landing skids (`2.7 m` tall). Choosing this gives a bold, compact explorer silhouette whose forward canopy aligns cleanly with `render-craft`'s chamfered perimeter struts (`packages/render/src/craft/craft.wgsl`) and lands cleanly in forest clearings.

![Option A — Swept Delta Cruiser](2026-12-09-personal-ship-silhouette/option-a-delta-cruiser.png)

b) **Twin-Boom Explorer Surveyor** — A `9.0 m` wide central cabin pod flanked by twin parallel thruster booms (`6.6 m` span), dual rear nozzles, a high rear cross-wing bridge, and tall wide-stance landing skids (`2.9 m` tall). Choosing this leans into an industrial survey-craft look, at the cost of a wider landing footprint, dual smaller bells instead of one central rear bell, and side booms framing lateral cockpit views.

![Option B — Twin-Boom Explorer Surveyor](2026-12-09-personal-ship-silhouette/option-b-twin-boom-surveyor.png)

c) **Needle-Nose Chord Dart** — A `9.4 m` slender intercept hull with a long tapered nose, steeply raked mid-aft canopy, clipped `4.8 m` stub fins, a single dorsal ridge fin, recessed rear bell, and tri-skid legs (`2.5 m` tall). Choosing this gives the sharpest high-speed silhouette, at the cost of a longer forward nose obstructing downward landing views and a more fighter-like than explorer-like read.

![Option C — Needle-Nose Chord Dart](2026-12-09-personal-ship-silhouette/option-c-needle-dart.png)

## Recommendation

**Option a) Swept Delta Cruiser.** It balances Ringworld atmospheric-glider heritage with sub-orbital chord-drive capability (`docs/design/13-fast-travel.md`, `33-visual-target.md`), matches `render-craft`'s minimal chamfered canopy corner struts and `eyeOffsetM = 1.80 m` sightline without nose occlusion, fits comfortably in clearings at `9.0 m × 6.2 m`, and reads unmistakably from every side. `tools/models/generate/personal-ship.ts` implements Option A while awaiting Paul's sign-off.

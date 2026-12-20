# Building catalogue content (#7188, part 1 of 3)

Fleet implementer. Split the previously integrated #7300 at the operator's request. This first slice is the twenty model recipes, linear tints, UI catalogue and controls. No sim or rendering path changes yet. The palette still exposes five buttons without an expanded unlock list. The browser fixture provides all twenty and exercises the finish control. The model test bounds every recipe and checks the planned vertex/index arena.

The [original session log](2026-12-19-content-building-parts-expansion.md) and [Metal 3 report](https://github.com/PaulKinlan/ring-world/pull/7300#issuecomment-7877234436) document the combined tree at 4e07d6bea, not new checks on this split. Rendering and the sim/web path follow separately; #7205 owns registration.

# 2026-12-08: M1.5 water broken into seven tasks (planning thread, Claude)

- Paul asked for open items to be moved on (11:18 UTC). The plan's M1.5 list (section
  18) has water after trees and the graphics uplift, but water had no task files.
- Wrote seven, from `docs/design/35-water.md` and its accepted decisions (rivers first,
  shared fill and local splash, no damming yet, rim cascades): `contract-water`,
  `content-water-looks`, `worldgen-water-network`, `worldgen-water-carve`, `sim-water`,
  `render-water`, `render-waterfalls`.
- Left out on purpose: the fill resolver and water ops (they need the edit volume, M2),
  groundwater and flooded caves (with caves), FFT ocean, caustics and the cosmetic
  shallow-water simulation (after Paul has seen the first water), weather-driven river
  levels (WA5 is still open).
- `render-water` depends on the graphics uplift's shared targets
  (`render-hifi-integration`, `render-reflections`), so the worldgen half can start
  first.
- Not broken down yet: the explore loop (section 18) and M2 digging. Those wait for
  Paul's look at M1, as the plan says.

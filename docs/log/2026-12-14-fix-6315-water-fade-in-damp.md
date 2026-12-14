# 2026-12-14 — Fix `SEG_FADE_IN` / `SEG_FADE_OUT` and raised-junction `dampA` trench carving (`#6315`)

- **Tool:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/fix-6315-water-fade-in-damp`
- **Issue:** `Closes #6315`

## Root Cause Investigation

Reproduced on `/r/ranlel-vospe-donpos/ba-bil/78.483,72.992?t=0.229&look=92.4,-36.9&class=small&terrainVersion=2`:
- Around `L4(203,78)` (`s=[207872..208896], u=[79872..80896]`, `lake=1`, `lakeLevel=553.51 m`), uncarved `terrainVersion=2` base height is `321..389 m`, while `lakeAt` (`packages/worldgen/src/water/carve/valley.ts:866-880`) raises the lake shoreline rim to `553.8 m`.
- Along outflow `seg[116]` (`flags = SEG_FADE_IN | SEG_STREAM`, `hw = 3.0 m`), `evalSegmentsInBlock` (`valley.ts:526, 538`) fades the segment's own `raiseA` down toward `base`, while line `552` keeps `dampA = 1` inside `d < hw`. `valley.ts:904-906` then multiplies `lakeAt`'s `+195 m` `raiseA` by `(1 - dampA) = 0`, punching a `6 m`-wide, `195 m`-deep trench (`maxJump = 216.7 m` on `L4(203,78)`).
- In addition, at raised segment-to-segment junctions such as `(209920, 78848)` (`seg[116]` -> `seg[106]`, both at `553.5 m` over `base = 264.2 m` with `fade = 0`), mutual `dampA = 1` zeros both segments' equal `raiseA` values down to `base` (`553.3 -> 264.2 -> 553.8 m`).

## Progress

- Claimed `#6315`, opened draft PR, analyzing exact `valley.ts` + `tile-wasm` parity fix and `v1` golden compatibility.

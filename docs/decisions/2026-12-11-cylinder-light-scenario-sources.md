# 2026-12-11. Which light sources each cylinder scenario gets

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul (card in thread "Finish O'Neill cylinder worlds", 2026-12-14 00:18 UTC: "Accept all four"); proposed by Claude

## Context

Decision `2026-12-10-cylinder-light-sources` makes a closed cylinder's light a list of physical sources (`RingSpec.lightSources`: `sun-through-windows` and `axial-line`). It leaves open which list each scenario gets. The scenarios are the open ring and the four closed cylinder presets in `packages/render/src/sky/oneill.ts`.

## Decision

- **Open ring:** no list. It stays lit by its own `light` scheme.
- **A closed cylinder with window strips** (`bands >= 2`, the banded preset or any preset built with a strip count): one `sun-through-windows` source. Its strip count follows the spec (an odd `bands` n means n land and window pairs, so 2n strips, as `windowBandPairCount` reads it) and its mirrors are 45 degrees (`maxTiltRad = pi / 4`). The star enters only where there is a window strip.
- **A closed cylinder with continuous land** (`bands < 2`: Island Three, the three-strip preset, the topopolis): one `axial-line` source. Continuous land has no window to admit the star, so it is lit from the axis.
- **One line source per cylinder, however many strips the lamp has.** The three-strip preset's light strips are modelled as a single axial line carrying their combined power, and the topopolis rod as a single line; the model has no circumferential structure for a lamp, and a lamp's wall irradiance does not depend on how it is divided around the axis.
- **Lamp power** is `powerWPerM = E * 2 * pi * R` with `E = 1000 W/m^2`, since `axialLineIrradiance` returns `powerWPerM / (2 * pi * R)`. A lamp at full output therefore gives about one solar constant on the wall at the preset radius.
- **Day clock:** every source takes its `dayLengthS` and `phase` from the base spec's light scheme (orbital, then artificial) and otherwise uses one spin period `rotationS` from phase 0. The preset stores a function of that clock and the strip count, so the list stays consistent when `opts.bands` changes.

## Consequences

- A banded preset built with one band becomes lamp-lit, and a continuous preset built with strips becomes window-lit, with no extra case.
- The wall irradiance is a single figure per preset radius, so a preset with a larger radius has a proportionally larger `powerWPerM` and the same wall brightness.
- The sources reach the shader through the WGSL mirror in `packages/light/src/shader/cylinder-sources-wgsl.ts`; wiring them into the sky pass is separate render work behind a flag.
- Not chosen: separate lamp sources for the three strips (adds no wall irradiance the aggregate lacks); lighting continuous land with the star (it has no opening to admit it).

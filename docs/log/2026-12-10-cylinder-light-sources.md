# 2026-12-10: physical light sources for closed cylinders, the CPU model

Tool: Claude (Sonnet 5.5), working with the fork owner.

First step of decision `2026-12-10-cylinder-light-sources`: `packages/light/src/cylinder-sources` models what lights a closed cylinder, as pure functions of the cross-section and time. `sun-through-windows` is the star entering an Option B cylinder's window strips and crossing as a chord set by the mirror tilt (landing at `phi + pi - 2 tilt`, incidence equal to the tilt), so the lit patch moves round the floor through the day and floor irradiance is `cos(tilt)` times the beam: the test integrates the floor and checks that it equals the flux entering the windows. `axial-line` is a lamp along the spin axis spreading its power per metre over the wall (`P / (2 pi R)`), following the day. `cylinderSourcesIrradiance` sums a list of sources.

Not done here: reading the source list from a ring spec (a `packages/core` contract change, in its own pull request), the WGSL shader and the render integration behind a flag with the hero and laptop settings and before and after screenshots (they need a real GPU). The model is mirrored one-to-one by the shader later, so the shader can be tested against it.

Checked locally: `tsc` and `biome` clean, the new tests pass (power conservation, noon symmetry, night darkness).

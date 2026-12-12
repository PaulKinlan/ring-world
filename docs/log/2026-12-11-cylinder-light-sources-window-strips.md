# 2026-12-11. Window strips follow the mirrors under the cylinder light sources

**Tool:** Claude (Opus 5.5)
**Branch:** `claude/cylinder-light-sources-up` (task `cylinder-light-sources-shader`)

## The defect

In the real-GPU screenshots `docs/log/gpu/2026-12-11-cylinder-light-sources-shader/island-three-banded-night-{on,off}.jpg` the window strips of the banded cylinder stay bright white at the sources' night with `?flags=cylinder-light-sources`, the same as with the flag off. The white is the external mirror panel that `evalOneillWindowBand` (`packages/render/src/sky/oneill.ts`) draws beyond the glazing: it covered the window at full coverage whatever the mirrors' state, and its lit face was `2.15 * spec * (0.28 + 0.72 * skyLight)`, so even at the night floor sky light (0.02) it stayed at about half of full brightness, which tone-maps to near white, and the stars never showed through.

The sky light the window band reads (`sky.localMeta.x`, `surfaceLit = localSkyLight` for window pixels) already came from the sources with the flag on (`cylinderSkyLightAt` writes it in both `SkyPass` and `HifiSkyPass`), so the scheme's clock was not reaching the window; the panel's own constants were the fault.

## What I did

1. **Mirror state into the window band.** `evalOneillWindowBand` takes `sourcesLit` and `mirror` (`windowMirrorStateWgsl` output: x = beam tilt, y = open). With `sourcesLit`, the panel covers the window in proportion to `open` (shut mirrors leave the glazing and the star field beyond it), and its lit face is the admitted fraction `open * cos(tilt)` (the same factor `cylSourcesLight` uses for the sky light), 0 at the sources' night and 1 at their noon; dusk follows the mirrors' closing. The frame steel (border walls and mullions, `ribCol`) loses its starlit floor (`0.38 + 0.62 * skyLight` becomes `skyLight`), so it darkens with the interior instead of staying a pale lattice at night. Without `sourcesLit` each of the three changed values is the old expression as the false arm of a `select`, so the scheme-lit path is unchanged.
2. **Both sky passes.** `sky.wgsl` (`SkyPass`) and `hifi-sky.wgsl` (`HifiSkyPass`) set `sourcesLit` only when the cylinder override is on (`SKY_CYL_SOURCES`, `HSKY_CYL_SOURCES`) and a window source is packed (`sky.cylWin.x >= 2`), and only then evaluate the mirror state from the packed window and clock rows. Flag-off pipelines, open rings and lamp-only cylinders pass `false` and a zero vector.
3. **No scheme light inside a window-lit cylinder.** Both passes drew the scheme's Scheme C source (axis-line hoop or track sun) unless a lamp was packed, so a window-lit cylinder on an artificial base ring showed a hoop running on the scheme's clock. The gate is now `cylLamp.x <= 0 && cylWin.x < 2` under the cylinder override, in `sky.wgsl` and `hifi-sky.wgsl`; flag-off pipelines still take the first operand (`SKY_CYL_SOURCES == 0u`, `HSKY_CYL_SOURCES == 0u`), and lamp-lit cylinders were already excluded, so neither changes. The task file's out-of-scope note says so.
4. **Not done: the panel's geometry does not swing with the tilt.** The drawn panel is hinged at the axial end of the window (`+W/2`) and reflects along the spin axis, while the source model tilts the beam around the circumference (`(-sin tilt, 0, cos tilt)`, landing at `centre + pi - 2 tilt`). Rotating the drawn panel by half the tilt about its hinge would turn it about the wrong axis, so the tilt enters only through `cos(tilt)` in the brightness. Making the drawn mirror agree with the model's beam direction is a geometry change of the panel and is left as it is.

## Tests

`packages/render/src/sky/cylinder-sources.browser.test.ts`, new case for `SkyPass` and `HifiSkyPass`: the banded preset with its scheme's clock half a day from its sources (`shiftSchemeClock`, now also for orbital rings), so a window drawn from the scheme's clock would be at the opposite state; the camera on land strip 0 looks straight up across the axis at the middle of window strip 1, and a 12 by 12 pixel block at the frame centre is the window (checked against the luma map the test logs). Flag on, the block's mean luma must be below 40 at the sources' night (day fraction 0.95) and above 120 at their noon.

Measured in headless Chromium on m3-macbook, whose WebGPU adapter is the M3's own GPU (`vendor: apple`, `architecture: metal-3`, not the fallback adapter), mean block luma out of 255:

| Pass | Flag off, sources' night | Flag on, night, before the fix | Flag on, night | Flag on, noon |
| --- | --- | --- | --- | --- |
| `SkyPass` | 147 | 147 | 4.2 | 187 |
| `HifiSkyPass` | 147 | 147 | 4.4 | 190 |

The block is the middle of the glazing, clear of the mullions, so the frame change does not move these numbers. The test also asserts the flag-off night block is above 100, so the block is known to be the window. Break-the-code check: with `oneill.ts`, `sky.wgsl` and `hifi-sky.wgsl` put back to the branch head and the test kept, the new case fails in both passes (147 against the ceiling of 40) and the other nine pass; with the change back, all eleven pass. Red and green were each run twice and agreed (the stale `?raw` shader the earlier logs saw did not show).

Second new case, both passes: the banded preset on an airless axis-line base, scheme clock aligned and shifted half a day, at the mirrors' night. Flag off the two frames differ (the hoop follows the scheme); flag on they must be identical. With the old Scheme C gate it fails in both passes (87 % of pixels differ); with the new gate it passes.

**Screenshot setup, reproduced in a test.** A throwaway Chromium test (not committed) rendered the banded preset on the orbital reference base (the bench shots use `copper-arch` with `class=small&light=artificial`, so this is not the same ring) from land strip 0, 1.4 km up, looking along the axis at the end cap (yaw pi/2, pitch 0.35, field of view 1.6), 480 by 270, at the sources' day (t = 0.5), dusk (0.72) and night (0.9), flag off and on, for `HifiSkyPass` and `SkyPass` alone (no terrain or other passes, so not the page the bench photographs; the same Metal adapter as above). Flag on, the window strips are bright mirrors at day, still bright with a narrower panel at dusk, and at night show the dark glazing, a faint frame and the stars, where the flag-off frames keep the white panels at every time.

## Checks (no performance figures)

All on m3-macbook (headless Chromium on its Metal adapter for the browser tests), with this worktree's files copied over a worktree of the host's clone, because this Mac was overloaded:

- `packages/render`: `tsc --noEmit` clean.
- Node: `vitest run --project node src/sky src/atmosphere-hifi` (29 files, 200 tests) pass.
- Chromium: `vitest run --project chromium-isolated src/sky src/atmosphere-hifi src/wgsl/wgsl-compile.browser.test.ts` (12 files, 56 tests) pass, including `sky/pass.browser.test.ts` and `atmosphere-hifi/pass.browser.test.ts` with their goldens unchanged, `sky/cylinder-sources-wgsl.browser.test.ts` and `sky/cylinder-sources.browser.test.ts`.
- `biome check --write` on the touched TypeScript (one formatting fix in the test, brought back here).
- `node tools/check/src/cli.ts`: passed.
- **Flag-off and sourceless output is byte-identical.** The sky and hifi goldens (`great-night`, `tuned-night`, `atmo-hifi-seam`) do not render a banded cylinder, so they never run the window band and prove nothing here. A throwaway Chromium probe (not committed) hashed (FNV-1a) every pixel of 15 frames per case (three poses, including the banded golden-test pose and straight up at a window, five times of day) for both passes at `high` and `low` quality, with the branch head's `oneill.ts`, `sky.wgsl` and `hifi-sky.wgsl` and then with this change: the banded preset flag off on an orbital and on an axis-line base, and flag on for continuous Island Three, the three-strip preset and the open ring. All 20 hashes were equal. As a control, the banded preset flag on gave different hashes in all four pass and quality combinations, so the probe sees the change where it should.

## Left unfinished

- The real-GPU screenshots (`pnpm bench --gpu-check cylinder-light-sources-shader`) are not re-taken; the pull request keeps `needs-gpu-check`.
- The panel geometry (item 4 above): a flag-on redesign of the drawn mirror is a visual choice for the planning agent, and a flag-off change is outside this change's byte-identity requirement.

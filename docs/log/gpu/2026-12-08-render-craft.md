# render-craft GPU check — Apple Metal 3 (2026-12-08 / updated 2026-12-09)

- **Tool / model:** `[antigravity gemini-4-neon]`
- **Hardware:** `apple · metal-3` (`Chrome 159.0.8154.6`, headless hardware WebGPU, `--enable-dawn-features=disable_timestamp_query_quantization`)
- **Command:** `node tools/bench/gpu-checks/render-craft.ts --flash-check --out=docs/log/gpu/2026-12-08-render-craft`
- **Console / page / WebGPU errors:** `0`

## Performance (`gpu.craft`)

| Scenario | Tier | Mode | `gpu.craft` (p50 / p95) | `render.frame` CPU (p50 / p95) | Draw | Budget | Status |
| --- | --- | --- | --- | --- | --- | ---: | --- |
| `suit-boost` | laptop (`1920x1080`) | coalesced | `0.000 / 0.000 ms` | `0.097 / 0.190 ms` | `6v / 10t` | `<= 0.15 ms` | PASS |
| `flycycle-water` | laptop (`1920x1080`) | coalesced | `0.000 / 0.000 ms` | `0.100 / 0.200 ms` | `6v / 30t` | `<= 0.15 ms` | PASS |
| `flycycle-land` | laptop (`1920x1080`) | coalesced | `0.000 / 0.000 ms` | `0.100 / 0.200 ms` | `6v / 18t` | `<= 0.15 ms` | PASS |
| `ship-mach` | laptop (`1920x1080`) | coalesced | `0.000 / 0.000 ms` | `0.100 / 0.300 ms` | `24v / 18t` | `<= 0.15 ms` | PASS |
| `ship-vacuum` | laptop (`1920x1080`) | coalesced | `0.000 / 0.000 ms` | `0.100 / 0.200 ms` | `24v / 0t` | `<= 0.15 ms` | PASS |
| `ship-mach-standalone` | laptop (`1920x1080`) | standalone | `0.104 / 0.107 ms` | `0.096 / 0.196 ms` | `24v / 18t` | `<= 0.45 ms` | PASS |
| `suit-boost` | hero (`2560x1440`) | coalesced | `0.000 / 0.000 ms` | `0.097 / 0.197 ms` | `6v / 18t` | `<= 0.20 ms` | PASS |
| `flycycle-water` | hero (`2560x1440`) | coalesced | `0.000 / 0.000 ms` | `0.100 / 0.200 ms` | `6v / 60t` | `<= 0.20 ms` | PASS |
| `flycycle-land` | hero (`2560x1440`) | coalesced | `0.000 / 0.000 ms` | `0.099 / 0.199 ms` | `6v / 36t` | `<= 0.20 ms` | PASS |
| `ship-mach` | hero (`2560x1440`) | coalesced | `0.000 / 0.000 ms` | `0.098 / 0.300 ms` | `24v / 36t` | `<= 0.20 ms` | PASS |
| `ship-vacuum` | hero (`2560x1440`) | coalesced | `0.000 / 0.000 ms` | `0.098 / 0.198 ms` | `24v / 0t` | `<= 0.20 ms` | PASS |
| `ship-mach-standalone` | hero (`2560x1440`) | standalone | `0.217 / 0.450 ms` | `0.099 / 0.300 ms` | `24v / 36t` | `<= 0.45 ms` | PASS |

## Accessibility & Visual Checks

- **Photosensitivity (`--flash-check`, 2 s boost ignition + cutoff):** `0.25 Hz` (`reversals = 1`, `peak = 0.97`, `end = 0.03`, limit `<= 3.0 Hz`) — **PASS**.
- **Occlusion (`<= 14%` lower viewport, `0%` central sightline):** Verified in `packages/render/src/craft/pass.browser.test.ts` (`flycycle` total changed pixels `<= 14%`, `centerDiffPixels === 0` across `flycycle`, `shipAtmo`, and `shipVacPulse`, and seam delta `<= 4` across the inner Mach strip edge).
- **Captures (`2560x1440`, `docs/log/gpu/2026-12-08-render-craft/`):**
  - `flycycle-water.png`: sculpted brushed-titanium cowl, anchored swept winglets, curved Fresnel windscreen rim, 10-segment cyan capacitor bar + center roll pip, and velocity-swept sea-spray ribbons.
  - `flycycle-land.png`: sculpted cowl with dusty ochre velocity-swept terrain-skim wake.
  - `ship-mach.png`: unified mitered titanium canopy framing with live view-space sun bevels, C2-smooth exterior Mach plasma composited behind struts (zero box seam), and perspective-radial HDR boost streaks.
  - `ship-vacuum.png`: exact `0` Mach shimmer in vacuum (`airDensity = 0`), clean mitered dark aerospace struts catching starlight and ring bounce.

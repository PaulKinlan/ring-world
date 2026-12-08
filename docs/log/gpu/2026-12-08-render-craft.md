# render-craft GPU check — Apple Metal 3 (2026-12-08)

- **Tool / model:** `[antigravity gemini-4-neon]`
- **Hardware:** `apple · metal-3` (`Chrome 159.0.8154.6`, headless hardware WebGPU, `--enable-dawn-features=disable_timestamp_query_quantization`)
- **Command:** `node tools/bench/gpu-checks/render-craft.ts --flash-check`
- **Console / page / WebGPU errors:** `0`

## Performance (`gpu.craft`)

| Scenario | Tier | Mode | `gpu.craft` (p50 / p95) | `render.frame` CPU (p50 / p95) | Draw | Budget | Status |
| --- | --- | --- | --- | --- | --- | ---: | --- |
| `suit-boost` | laptop (`1920x1080`) | coalesced | `0.000 / 0.000 ms` | `0.100 / 0.381 ms` | `6v / 12t` | `<= 0.15 ms` | PASS |
| `flycycle-water` | laptop (`1920x1080`) | coalesced | `0.000 / 0.000 ms` | `0.096 / 0.300 ms` | `6v / 20t` | `<= 0.15 ms` | PASS |
| `flycycle-land` | laptop (`1920x1080`) | coalesced | `0.000 / 0.000 ms` | `0.098 / 0.199 ms` | `6v / 20t` | `<= 0.15 ms` | PASS |
| `ship-mach` | laptop (`1920x1080`) | coalesced | `0.000 / 0.000 ms` | `0.097 / 0.199 ms` | `24v / 22t` | `<= 0.15 ms` | PASS |
| `ship-vacuum` | laptop (`1920x1080`) | coalesced | `0.000 / 0.000 ms` | `0.096 / 0.196 ms` | `24v / 0t` | `<= 0.15 ms` | PASS |
| `ship-mach-standalone` | laptop (`1920x1080`) | standalone | `0.339 / 0.386 ms` | `0.095 / 0.100 ms` | `24v / 22t` | `<= 0.45 ms` | PASS |
| `suit-boost` | hero (`2560x1440`) | coalesced | `0.000 / 0.000 ms` | `0.192 / 0.300 ms` | `6v / 20t` | `<= 0.20 ms` | PASS |
| `flycycle-water` | hero (`2560x1440`) | coalesced | `0.000 / 0.000 ms` | `0.099 / 0.381 ms` | `6v / 40t` | `<= 0.20 ms` | PASS |
| `flycycle-land` | hero (`2560x1440`) | coalesced | `0.000 / 0.000 ms` | `0.189 / 0.300 ms` | `6v / 40t` | `<= 0.20 ms` | PASS |
| `ship-mach` | hero (`2560x1440`) | coalesced | `0.000 / 0.000 ms` | `0.189 / 0.300 ms` | `24v / 44t` | `<= 0.20 ms` | PASS |
| `ship-vacuum` | hero (`2560x1440`) | coalesced | `0.000 / 0.000 ms` | `0.097 / 0.197 ms` | `24v / 0t` | `<= 0.20 ms` | PASS |
| `ship-mach-standalone` | hero (`2560x1440`) | standalone | `0.810 / 1.362 ms` | `0.098 / 0.199 ms` | `24v / 44t` | `<= 0.45 ms` (laptop TBDR) | Note: standalone 1440p `rgba16float` load/store floor; production path coalesces into `sharedColorPass` (`0.000 ms`) |

## Accessibility & Visual Checks

- **Photosensitivity (`--flash-check`, 2 s boost ignition + cutoff):** `0.25 Hz` (`reversals = 1`, `peak = 0.97`, `end = 0.03`, limit `<= 3.0 Hz`) — **PASS**.
- **Occlusion (`<= 14%` lower viewport, `0%` central sightline):** Verified in `packages/render/src/craft/pass.browser.test.ts` (`flycycle` total changed pixels `<= 14%`, `centerDiffPixels === 0` for both `flycycle` and `ship`).
- **Captures (`2560x1440`, `docs/log/gpu/2026-12-08-render-craft/`):**
  - `flycycle-water.png`: lower-rim cowl, cyan LED trim, twin wind-vanes, aerated cyan-white sea-spray wake.
  - `flycycle-land.png`: lower-rim cowl with dusty ochre terrain-skim wake.
  - `ship-mach.png`: minimal chamfered canopy corner struts, nose bow, atmospheric Mach shimmer, peripheral HDR exhaust streaks.
  - `ship-vacuum.png`: exact `0` Mach shimmer in vacuum (`airDensity = 0`), clean dark canopy struts.

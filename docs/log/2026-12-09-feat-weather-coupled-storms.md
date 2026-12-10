# 2026-12-09 — World-Coupled Living Storms (`?flags=weather-coupled`, Concept Sweep Lens 2 #1)

Tool/model: `[antigravity gemini-4-neon]` (`@terrain-fix`).

## What was built

Upgraded `WeatherPass` (`packages/render/src/weather/**`) and added the lazy, cold-boot-diet-safe `?flags=weather-coupled` runtime (`apps/web/src/flags/weather-coupled.ts`, `apps/web/src/weather-coupled/**`) implementing Concept Sweep Lens 2 #1 (World-Coupled Living Storms):

1. **Render Pass Upgrade (`packages/render/src/weather/{types,model,pass}.ts`, `weather.wgsl`):**
   - Extended `WeatherUniforms` cleanly from `5 × vec4<f32>` to `6 × vec4<f32>` (`WEATHER_UNIFORM_FLOATS = 24`, `96 B`) adding `coupled = (coupledStrength, camFwdS, camFwdU, camPitchRad)` and optional `stormAzRad` / `coupledStrength` fields on `WeatherRenderSample` & `WeatherDebugOverride`, plus `WeatherPass.setCoupledStorms(enabled)`.
   - When `coupledStrength == 0` (`?flags=weather-precip` alone), output stays bit-identical to the baseline pass (zero regressions, zero golden diffs).
   - When `coupledStrength > 0` (`?flags=weather-coupled`):
     - **3D-parallax wind-slanted rain/snow/dust sheets:** couples BOTH crosswind (`rightWind`) and headwind/tailwind (`fwdWind`) with camera pitch foreshortening, gust-wave modulation, and a 4th far depth-occluded veil (`d3 = 42 m`).
     - **Directional cloud-to-cloud sheet lightning around `flashAz`:** aligns sky-ray azimuth against `(flashAzCos, flashAzSin)` to focus anvil-cloud sheet glow and wet-surface/rain-streak specular flashes toward the active storm bearing while keeping amplitude strictly WCAG 2.2 SC 2.3.1 bounded (`<= 0.18`, `<= 1 / 3.5 s`).
     - **Atmospheric storm-front horizon darkening & squall curtain:** darkens and cools the approaching storm-bearing horizon arc even before precipitation arrives (`stormIntensity > 1e-4`), while preserving 0-draw fast-skip on clear sky and vacuum rings.
     - **Wet-basin specular sheen modulation:** extends wet-surface ground sheen to `220 m` with lowland basin affinity, raindrop ripple shimmer, and directional storm-flash glint.
2. **Lazy Web Runtime & Auto-Discovered Render Bridge (`apps/web/src/flags/weather-coupled.ts`, `apps/web/src/weather-coupled/{render-bridge,boot,weather-coupled.test}.ts`):**
   - Zero static value imports from `@arcward/{audio,render,sim,terrain,ui,worldgen}` in `apps/web/src/flags/weather-coupled.ts` (cold-boot bundle diet safe); auto-discovered by Flag Hub (`#2328`) and `render-bridges.ts`.
   - `estimateStormFrontAzimuthRad()` probes `@arcward/worldgen`'s `weatherInto` across a 4-point `±8 km` compass stencil around the player to find the true steepest storm-cell bearing (falling back cleanly to upwind bearing).
   - Streams sanitized coupled samples at 2 Hz over a dedicated `__arcwardWeatherCoupledPort` MessagePort, respects `prefers-reduced-motion`, supports `?storm=squall|snow|dust|live` preview overrides, resets cleanly across ring swaps, and tears down cleanly in `stop()`.

## Verification & Measurements

- `node tools/check/src/cli.ts`: PASS (all 14 checks incl. `wgsl`, `exports`, `no-innerhtml`, `no-aw-ui-hidden`, `content-manifest`)
- `biome check` (9 files): PASS (`0` issues)
- `tsc --noEmit` (`@arcward/render`, `@arcward/web` browser + `tsconfig.node.json`): PASS (`0` errors)
- `@arcward/web vite build`: PASS (`1.24 s`)
- `@arcward/render` Node Vitest (`src/weather/`): **2/2 files, 8/8 tests PASS** (`WeatherPass CPU model+pack: 350 ns/frame` vs `2,000 ns` real budget — `5.7×` headroom)
- `@arcward/render` Chromium WebGPU (`chromium-isolated` `src/weather/pass.browser.test.ts`): **1/1 file, 3/3 tests PASS (`289 ms`)** — verified 0-draw clear sky, approaching storm-front horizon darkening, directional cloud-to-cloud sheet lightning contrast (`yaw = 0` vs `yaw = π`), and 3D wind-slanted rain/snow/dust sheets with `0` WebGPU validation errors.
- `@arcward/web` Node Vitest (`weather-coupled`, `flag-hub`, `skeleton/flags`, `render-bridges`): **4/4 files, 16/16 tests PASS**.
- Live Apple Metal 3 visual check (`/r/amber-hollow/ba-bos?class=tuned&t=0.40&look=15,5&flags=weather-coupled&storm=squall`, `1440×900 high`, Chrome `--use-angle=metal`, inspected by eye): **60 fps** (`16.7 ms avg, worst 16.7 ms`), `0` errors; crisp diagonal wind-slanted 3D rain sheets, depth-occluded foreground trees, wet-basin sheen on the `18 m` lakeside meadow, and slate storm-front darkening across the ridge.

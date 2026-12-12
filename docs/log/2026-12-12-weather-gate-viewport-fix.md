# Weather GPU check P1 viewport fix and Apple Metal 3 gate verification (#5321, PR #5341)

Tool: `[antigravity merger]`. Follow-up commit on PR #5341 addressing the P1 performance review thread (`tools/bench/gpu-checks/render-weather.ts:100`) and running real Apple Metal 3 hardware verification.

## What I did

1. Updated `runGpuCheck` in `tools/bench/src/runner.ts` to honor per-scene `viewport` (and optional `deviceScaleFactor`) overrides identically to `runBenchmarks`, switching Playwright contexts whenever the effective viewport changes and recording the actual measured resolutions in `summary.resolution`.
2. Added explicit scene viewports in `tools/bench/gpu-checks/render-weather.ts`:
   - `rainStormLaptop`: `1920x1080`
   - `snowSquallHero`: `2560x1440`
   - `clearFastSkipHero`: `2560x1440`
3. Extended `tools/bench/src/weather-cli.test.ts` to capture the Playwright context viewport for every measured scene and flash check, asserting `1920x1080` for `weather-rain-storm-laptop`, `2560x1440` for `weather-snow-squall-hero` and `weather-clear-skip-hero`, and `1280x720` for the flash scenes.

## Real Apple Metal 3 GPU verification

Ran `pnpm bench --gpu-check render-weather --headless` twice on real Apple Metal 3 hardware (`apple · metal-3`, `timestamp-query: true`):

- Both runs executed all 3 measured scenes (`weather-rain-storm-laptop` at `1920x1080`, `weather-snow-squall-hero` at `2560x1440`, `weather-clear-skip-hero` at `2560x1440`) and both WCAG flash captures (`weather-rain-storm-laptop`, `weather-hifi-storm-flash-hero` at `1280x720`).
- Both runs failed closed in `validateWeatherBenchSummary` with exit code `1` and zero files written to `docs/log/gpu/`:
  - Run 1: `laptop rain scene p95 2.042 ms exceeds 2.00 ms standalone budget`
  - Run 2: `laptop rain scene p95 2.131 ms exceeds 2.00 ms standalone budget`
- Filed #5409 for the `packages/render/src/weather/` laptop rain p95 follow-up.

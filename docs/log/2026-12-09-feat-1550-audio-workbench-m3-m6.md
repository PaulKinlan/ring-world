# 2026-12-09 — Audio Workbench M3–M6 (`#1550`)

Tool / model: `[antigravity gemini-flash-next]`

## What was built

Extended `packages/audio/workbench/index.html` and `packages/audio/workbench/main.ts` cleanly with interactive M3, M4, and M6 audition sections alongside the existing M1 wind skeleton and M2 ambience/footsteps/weather/stings controls:

- **M3 Fauna (`#fauna-*`):** density, ecology band, bird/insect/glider/herd layers, dawn chorus boost, gain slider, plus one-shot `triggerBird`, `triggerGlider`, `triggerHerd`, and dawn-chorus preset (`applyDawnChorusPreset`) audition buttons (`createFaunaAudioController`).
- **M4 Building (`#bld-*`):** building sound active toggle, part selector, structural wind-creak level, enclosure filter amount, sanctuary beacon toggle, plus `place`, `remove`, and sanctuary pulse triggers (`startBuildingAudio`).
- **M6 System-Space (`#sys-*`):** active toggle, orbital phase selector, cabin pressurization checkbox, cabin hum / launch surge / slipstream / plasma-heat sliders, plus `rim-launch`, `plasma-entry`, `gate-jump`, `dock-seal`, and `vacuum` audition triggers (`createSystemSpaceAudioController`).
- **Lifecycle (`teardownActive()`):** extended `teardownActive()` and `Start soundscape` so all 9 audio modules (wind, ambience, soundscape, footsteps, weather, stings, fauna, building, system-space) and the `AudioContext` tear down cleanly on `Stop` and mode switches.

## Checks & measurements

- **Headless Chromium (`packages/audio/workbench/index.html` via Vite + Playwright, `3,187 ms`):** verified `37/37` required M1–M6 DOM controls present, `Start soundscape` boots AudioWorklet + controllers, triggering M3/M4/M6 cues updates `#stats` JSON (`lastFaunaCue`, `lastBuildingCue`, `lastSystemSpaceCue`), `Stop` resets to `'Stopped.'`, and `Start ambience` -> `Stop` cycles cleanly with `0` console errors, `0` page errors, and `0` failed requests.
- **Local static/unit/build checks:** `biome check packages/audio/workbench/`, `node tools/check/src/cli.ts`, `pnpm --filter @arcward/audio typecheck`, `pnpm --filter @arcward/audio lint`, `pnpm --filter @arcward/audio exec vitest run --project node --reporter=dot`, and `pnpm --filter @arcward/web build` all pass on the committed SHA.

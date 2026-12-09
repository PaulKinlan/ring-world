# 2026-12-09 — `audio-building` (Wave M4-C, Issue `#1453`)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1453` (`task`, `size-M`, Wave M4-C)
- **Branch:** `antigravity/feat-audio-building`

## Design Notes

- Follows `docs/design/10-digging-and-building.md`, `25-audio.md`, `27-survival.md`, and `30-accessibility.md`:
  - Distinct zero-alloc procedural voices for all 5 M4-C structural parts (`timber-beam` woody thud, `stone-wall` chisel/settle crunch, `roof-slate` mineral clack, `alloy-strut` modal metallic chime, `shelter-beacon` warm harmonic chime).
  - Enclosed-shelter wind-muffling interior acoustics (`shelterEnclosure`, `windStrength`, `beaconWarmth`, `airDensity`), plus vacuum silence when `airDensity <= 0.005`.
  - Lazy idle gate (`active: false` creates zero `AudioWorkletNode`s until enabled) and safe teardown (`safeTeardownWorklet`) leaving caller `AudioContext` untouched.

## Measurements & Checks

- `pnpm exec biome check --write packages/audio/src/building packages/audio/src/index.ts`: `Checked 7 files in 6ms. No fixes applied.`
- `pnpm --filter @arcward/audio run typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/audio exec vitest run --project node`: `22 passed (22)` files (`126 passed (126)` tests in `2.29s`; `src/building/building.test.ts` `3/3` PASS in `231ms`).
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/building/start.browser.test.ts`: `1 passed (1)` (`46ms` test / `956ms` total) on real `OfflineAudioContext` + `'arcward-building'` `AudioWorklet`.
- `@arcward/perfkit` `measureBudget`: `[building audio bench] 128-frame stereo parts+shelter raw=0.0690 ms normalised=0.0690 ms factor=1.00 (budget <= 0.25 ms)`.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models`.
- `pnpm turbo run typecheck lint --affected`: `4 successful, 4 total` (`@arcward/audio`, `@arcward/web` typecheck & lint).
- `pnpm --filter @arcward/web build`: PASS (`built in 525ms`).

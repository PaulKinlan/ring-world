# 2026-12-09 — Wave 26 Sharded Task Specs & CI/Dev-Flow Retrospective (`Refs #736, #1844, #2047`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/docs-next-wave-specs-and-ci-retro`
- **Scope:** `docs/tasks/` + `docs/log/` only (`0` runtime/code/workflow edits).

## What Was Added

1. [`docs/tasks/feat-flycycle-and-ship-boost-hud.md`](../tasks/feat-flycycle-and-ship-boost-hud.md): sharded spec consolidating `?flags=flight-deck`, `?flags=craft-slipstream`, and `?flags=flight-trials` into an isolated Flycycle & Pulse-Boost Ship cockpit pack without touching `packages/core`.
2. [`docs/tasks/perf-metal3-bare-slash-60fps.md`](../tasks/perf-metal3-bare-slash-60fps.md): Phase 2 Apple Metal 3 bare-`/` optimization roadmap anchored in observed hardware scoreboard data (`docs/log/2026-12-09-m2-m6-metal3-scoreboard.md`, `docs/log/2026-12-09-metal3-post-resolve-audit.md`, `docs/log/2026-12-09-perf-736-groundcover-metal3.md`, `docs/log/2026-12-09-perf-736-sky-pass-metal3.md`), covering `GpuTimer.MAX_SEGMENTS = 32` (`#1577`), `PostPass` `autoExposure: false` (`#2280`), `TerrainPass` + prepass (`#1579`, `#794`), `ReflectionsPass`, `PostPass`/`ResolvePass`, `GroundCoverPass`, and `SkyPass`.
3. [`docs/tasks/perf-ci-runner-throughput-and-concurrency.md`](../tasks/perf-ci-runner-throughput-and-concurrency.md): dev-flow retrospective documenting:
   - Stacked `.github/workflows/main.yml` runs lacking `concurrency: { group: main-ci, cancel-in-progress: true }` (while `pr.yml` cancels per-PR and `main-red.yml` already skips stale commits).
   - `ui-flag-hub` auto-discovery removing cross-PR `WEB_FLAG_HUB_ENTRIES` conflicts (`catalog.test.ts`).
   - Measured `#2047` Chromium browser test & `#2315` Node Vitest savings (`ui-onboarding-and-privacy -86.8%`, `audio-soundscape -98.2%`, `worldgen-notable-features -99.6%`, Batch 3 `15` files `31.54s` incl. `#2246` pointer-lock fix, render/worldgen Node suites `-45.1%`).
4. [`docs/tasks/feat-ringworld-exploration-pack.md`](../tasks/feat-ringworld-exploration-pack.md): 10-way parallel exploration tool spec (`waypoints`, `eclipse-watch`, `biome-scanner`, `thermal-radar`, `arch-lens`, `star-compass`, `ring-codex`, `outpost-radio`, `ambient-mixer`, `flythrough-tours`) with `#5106` UI/a11y and `deltaPosS` invariants.

## Checks

Re-run cleanly after final edits:

- `node tools/check/src/cli.ts` — `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`
- `pnpm --filter @arcward/tool-check exec vitest run` — `7` files / `47` tests passed (`checks.test.ts` `readTasks` lint on all `docs/tasks/*.md` files)

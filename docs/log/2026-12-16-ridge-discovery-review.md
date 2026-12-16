# Ridge Discovery Review (#6503, Refs #6487, #5375)

Reproducible review route, opt-in hardware capture suite, and evidence evaluator for the complete Sill Weir ridge walk (`small`, `terrainVersion=2`, `fon-bol`, primary solo fault `ls-8` Water House) under `?flags=hero-landmarks,ring-repairs`.

## Reproducible Review Routes & Climate Matrix

| View / Approach | URL / Query | Purpose |
| --- | --- | --- |
| Horizon approach (`+895 m`) | `/r/sill-weir/fon-bol/22.745,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&q=low&flags=hero-landmarks,ring-repairs` | Primary 10 s skyline & tower recognition start |
| Dry channel (`+200 m`) | `/r/sill-weir/fon-bol/22.05,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&q=low&flags=hero-landmarks,ring-repairs` | Channel convergence & enclosure approach |
| Grazer basin (`+120 m`) | `/r/sill-weir/fon-bol/21.97,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&q=low&flags=hero-landmarks,ring-repairs` | Valley floor & fauna traversal context |
| Doorway threshold (`+4.6 m`) | `/r/sill-weir/fon-bol/21.855,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&q=low&flags=hero-landmarks,ring-repairs` | Exterior `+s` doorway apron, `Scan inlet`, 4-step repair |
| Control (no site encounter) | `/r/sill-weir/fon-bol/22.745,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&q=low&flags=hero-landmarks,no-ring-repairs` | Matched terrain control without Water House fault encounter |
| Ordinary wilderness (`+2,200 m`) | `/r/sill-weir/fon-bol/24.05,-29.768?t=0.5&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&q=low&flags=hero-landmarks,ring-repairs` | Open wilderness > `1,600 m` fade horizon baseline |

- Climate clocks evaluated per approach (`q=low` and `q=high` at `1920x1080`, plus portrait mobile `390x844` and landscape `768x432`): Dawn `t=0.268`, Noon `t=0.5`, Dusk `t=0.762` (plus arrival default `t=0.35`).
- End-to-end replay sequence: `tower (KeyH Clean View hidden -> guided)` -> `approach (200 m)` -> `grazer basin (120 m)` -> `entrance (+4.6 m doorway apron, 768x432 + 390x844 mobile)` -> `repair (Scan inlet + 4 wh-work steps + audio caption cue)` -> `return after reload (Replay approach + Look at arch)`.

## Files Added (`tools/bench/gpu-checks/ridge-discovery*`)

- [ridge-discovery-review.ts](../../tools/bench/gpu-checks/ridge-discovery-review.ts): Declarative `GpuCheckSpec` (`taskId: 'ridge-discovery-review'`), 3 seeded approaches × 3 clocks × Low/High capture matrix builder, travel-mode `BenchScene` specs (standing, walking, fast-flight, control, 390x844 mobile), `evaluateRidgeDiscoveryEvidence`, and `formatHumanTrialReplayScript`.
- [ridge-discovery/runner.ts](../../tools/bench/gpu-checks/ridge-discovery/runner.ts): CLI Playwright runner comparing bare `/` startup bytes/eager requests (zero encounter chunk leaks; optional `--control-url`) vs opt-in arrival, verifying `KeyH` Clean View + 6-step replay + `390x844` / `768x432` clearance, capturing `render.draws` and `mem.gpu.est` via `runBenchmarks`, and emitting optional local PNGs/JSON summaries outside Git (`#5306`).
- [ridge-discovery-review.test.ts](../../tools/bench/gpu-checks/ridge-discovery-review.test.ts): Pure-Node unit tests verifying `ridge-discovery-review` discovery (without runner exposure), 21-shot matrix generation, `evaluateRidgeDiscoveryEvidence` gates, and human replay protocol formatting.

## Needs a Real GPU & Human Trial Status

- **Stage 1 (off-GPU, `0` Chromium):** `biome check`, `tsc --noEmit`, `@arcward/tool-bench test:node`, and `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run prior to Draft PR.
- **Stage 2 (`needs-gpu-check` until `[chromium-slot]` Stage-2):** Live `apple · metal-3` capture of `ridge-discovery-review.ts` (bare vs opt-in bytes/requests, Low/High standing/walking/fast-flight/control GPU p50/p95, 21-view climate grid, 6-step reload sequence, and `tools/bench/visual/baselines/hardware` comparison) will run cleanly once `[chromium-slot]` is granted.
- **Human Unaided Discovery Trials (`n = 0`):** First-time 5-player recruitment (`>= 4/5` 10 s destination recognition and post-repair comprehension) remains pending via the reproducible protocol in `formatHumanTrialReplayScript()`.

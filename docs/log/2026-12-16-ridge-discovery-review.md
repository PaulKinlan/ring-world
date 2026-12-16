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

- [ridge-discovery-review.ts](../../tools/bench/gpu-checks/ridge-discovery-review.ts): Declarative `GpuCheckSpec` (`taskId: 'ridge-discovery-review'`), re-exporting pure fixtures/evaluators and running the CLI audit when executed directly (`70` LOC).
- [ridge-discovery/spec.ts](../../tools/bench/gpu-checks/ridge-discovery/spec.ts): Pure 3-approach × 3-clock × Low/High capture matrix builder, travel-mode `BenchScene` specs (standing, walking, fast-flight, control, 390x844 mobile), `evaluateRidgeDiscoveryEvidence`, and `formatHumanTrialReplayScript` (`348` LOC).
- [ridge-discovery/runner.ts](../../tools/bench/gpu-checks/ridge-discovery/runner.ts): Playwright hardware runner comparing production-bundle bare `/` startup bytes/eager requests (zero encounter chunk leaks; optional `--control-url`) vs opt-in arrival, verifying `KeyH` Clean View + 6-step replay + `390x844` / `768x432` clearance, summarizing `render.frame` / `gpu.frame` / `mem.*` counters via `runBenchmarks`, and emitting optional local PNGs/JSON summaries outside Git (`#5306`, `418` LOC).
- [ridge-discovery/dist-server.ts](../../tools/bench/gpu-checks/ridge-discovery/dist-server.ts): Ephemeral `viteBuild` static server for apples-to-apples production startup comparison against deployed `https://arcward.app` (`146` LOC).
- [ridge-discovery-review.test.ts](../../tools/bench/gpu-checks/ridge-discovery-review.test.ts): Pure-Node unit tests verifying `ridge-discovery-review` discovery (without runner exposure), 21-shot matrix generation, `evaluateRidgeDiscoveryEvidence` gates, and human replay protocol formatting.

## Stage-2 Real-GPU Evidence (`apple · metal-3`, `isHardware: true`)

Executed `node --experimental-strip-types tools/bench/gpu-checks/ridge-discovery-review.ts --control-url=https://arcward.app --out=<local-scratch-dir>` against Chrome `159.0.8154.6` (headless Metal 3, WebGPU timestamps enabled). Screenshots and raw JSON remain outside Git per `#5306`.

### Bare `/` Isolation vs Opt-In Arrival & Deployed Control

| Route | Requests | Transfer Bytes | Encounter Chunk Requests | HUD Nodes | Console / Page Errors |
| --- | --- | --- | --- | --- | --- |
| Local prod `bareHome` (`/?telemetry=off`) | `247` | `16,590,780 B` | `0` | `0` | `0` |
| Deployed `bareControl` (`https://arcward.app/?telemetry=off`) | `238` | `16,211,371 B` | `0` | `0` | `0` |
| Local prod `optInArrival` (`?flags=hero-landmarks,ring-repairs`) | `212` | `14,794,206 B` | `2` | `1` | `0` |

Note: the `+9` requests / `+379,409 B` difference between local production build `bareHome` and live `https://arcward.app` reflects intermediate `origin/main` commits ahead of Cloudflare's last production deploy (plus local uncompressed `Content-Length` headers vs Cloudflare CDN brotli); this PR adds zero runtime bytes to `apps/web` or `packages/*` and leaks `0` Water House assets or HUD nodes on bare `/`.

### Hardware Frame-Time, Render Pass & Memory Table (`apple · metal-3`)

| Bench Scene | Quality | `render.frame` p50 / p95 (ms) | `gpu.frame` p50 / p95 (ms) | `gpu.terrain` p95 (ms) | `gpu.atmosphere-hifi` p95 (ms) | `gpuSumP95` (ms) | Terrain Tiles Drawn | `mem.terrain` / `mem.trees` / `mem.gpu.est` (B) | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `ridge-stand-low` | `low` | `1.310 / 3.371` | `6.735 / 7.518` | `2.741` | `0.199` | `9.918` | `668` | `13,249,536 / 121,634,816 / 560` | `0` |
| `ridge-walk-low` | `low` | `1.459 / 3.556` | `6.136 / 9.588` | `3.134` | `0.201` | `14.498` | `706` | `13,249,536 / 60,817,408 / 256,362,361` | `0` |
| `ridge-fast-flight-high` | `high` | `1.669 / 4.815` | `7.413 / 16.918` | `5.031` | `0.136` | `21.845` | `803` | `26,499,072 / 159,383,552 / 560` | `0` |
| `ridge-control-low` | `low` | `1.042 / 3.586` | `6.315 / 7.181` | `2.849` | `0.186` | `11.323` | `668` | `13,249,536 / 60,817,408 / 560` | `0` |
| `ridge-mobile-low` (`390x844`) | `low` | `0.939 / 2.662` | `3.040 / 3.385` | `1.101` | `0.185` | `3.992` | `360` | `13,249,536 / 60,817,408 / 560` | `0` |

### Climate Capture Matrix, Replay Sequence & Visual Regression

- **21-shot capture matrix (`outDir`):** `18/18` Sill Weir climate shots (3 approaches × `{dawn t=0.268, noon t=0.5, dusk t=0.762}` × `{low, high}`) + `mobile-portrait-threshold` mounted `hudNodes: 1` with `0` page errors; `control-no-site-low` (`no-ring-repairs`) and `wilderness-open-low` (`+2,200 m`) mounted `hudNodes: 0` with `0` page errors.
- **End-to-end 6-step replay sequence (`passed: true`, `0` errors):**
  - `1.tower-clean: true` (`KeyH` Clean View hides `.aw-water-house`), `1b.tower-guided: true`, `2.approach: true` (`200 m`), `3.grazer-basin: true` (`120 m`).
  - `4a.entrance-768x432: true`, `4b.entrance-390x844-telemetry-off: true` (`top: 652.45, bottom: 827.80 <= 844`), `4c.entrance-390x844-first-visit: true` (on production `distServer` at `300 ms`).
  - `5.repair: true: caption=true` (`wh-scan` + 4x `wh-work`, `document` listeners observed `arcward:audio-soundscape-cue` & `arcward:audio-sting-caption`), `6.reload: true` (`wh-replay` + `wh-look-arch` persisted across reload).
- **Finding filed (`#6781`):** During live Vite dev-server first-visit checks on `390x844` without `?telemetry=off`, once `.aw-p-telemetry-notice` expands `.aw-privacy-card` (`height: 246.94 px`, `top: 478.42..725.36`), `@media (max-width: 640px)` pushes `.aw-water-house` down to `top: 731.36, bottom: 906.70` (**62.7 px clipped below the 844 px viewport**) and `.aw-bottom-left` down to `979.94 px`. Filed as `#6781` (`found,bug,size-S`).
- **Metal 3 visual regression suite (`pnpm --filter @arcward/tool-bench test:browser`):** `17/17` passed on `apple · metal-3` (`ref-first-light: 0.02%`, `ref-from-the-ridge: 1.24%`, `ref-high-day: 0.72%`, `ref-into-the-ground: 1.10%`, `ref-into-the-star: 0.17%`, `ref-long-dusk: 0.04%`, `ref-under-the-plate: 0.19%`).

## Verdict & Pending Human Discovery Trials

- **Recommendation:** **`hold` / `revise` pending `#6781` & human trials (`humanTrialsTotal = 0`).** All `apple · metal-3` GPU budgets, bare `/` zero-leak isolation, 21-view capture matrix, `17/17` visual baselines, and 6-step repair/reload persistence pass cleanly, **except**:
  1. First-visit `390x844` mobile layout clearance defect `#6781` (when `.aw-privacy-card` is expanded without `?telemetry=off`).
  2. Unaided first-time human discovery trials remain unrun (`n = 0`; target `>= 4/5` players recognizing destination within `10 s` and understanding post-repair change via `formatHumanTrialReplayScript()`).

# M3 “The Living Ring” — exit gate

**Open · [#4853](https://github.com/PaulKinlan/ring-world/issues/4853).** High-quality starts include part of M3. That is not sign-off. See the [graduation question for Paul](../questions/2026-12-11-m3-living-ring-graduation.md) and [milestone plan, §3](../plan/2026-12-09-future-milestones.md).

## Try each area

Start on a desktop at High quality. Each link requests the listed features **in addition to** the other defaults. Check the active flags with Shift+F. A new landing need not have a storm, herd or cave in view.

| Try on arcward.app | High defaults | Opt-in extras in the link | What to look for |
| --- | --- | --- | --- |
| [Wildlife](https://arcward.app/?flags=fauna,ecology,migration-flocks) | `fauna`, `ecology` | `migration-flocks` | Watch nearby animals steer around each other. Open the field readout with Shift+E, then look up for seasonal flocks. |
| [Weather](https://arcward.app/?flags=weather,weather-precip,weather-coupled,terminator-weather) | `weather`, `weather-precip`, `weather-coupled` | `terminator-weather` | Check conditions with Shift+W. Compare clear air with slanting precipitation during a storm. Watch for mist or gusts near a shadow edge. |
| [Seasons and plants on the arch](https://arcward.app/?flags=overview-plants,ecology,season-look,photo-mode,year-scrub) | `ecology`, `season-look`, photo mode | `overview-plants`, `year-scrub` | Look for plant colour on the overhead band. Open photo mode (Shift+P) and move the year dial. Compare foliage and snow cover, then close it to return to the live view. The dial previews a year; it does not advance the simulation. |
| [Caves](https://arcward.app/?flags=underground-caves,caves-lighting) | `underground-caves`, `caves-lighting` | None | Walk from a cave mouth into shade. Look for light shafts below openings and toggle the suit lamp with Shift+C to check nearby walls. |

[Optional tools](https://arcward.app/?flags=arch-telescope,seed-carrying,follow-migration,fauna,ecology,migration-flocks): press `.` to inspect the arch, gather seeds from a mature tree and plant a grove elsewhere, or join a herd and follow its next waypoint. `arch-telescope`, `seed-carrying` and `follow-migration` are separate opt-ins, not prerequisites for the four trials.

## What the comparison switches mean

[Normal start](https://arcward.app/) versus [living-ring defaults suppressed](https://arcward.app/?flags=no-living-ring) compares a **group**, not M3 alone. [#5522](https://github.com/PaulKinlan/ring-world/pull/5522) added `season-look`, `hero-landmarks` and `habitat-lights` to that group. [#5547](https://github.com/PaulKinlan/ring-world/pull/5547) made sky migrations, terminator weather and arch plants opt-in again. The umbrella therefore removes landmarks and lights too, and neither page requests those three extras.

For a closer comparison with normal High defaults, [disable only the eight M3 defaults](https://arcward.app/?flags=no-fauna,no-ecology,no-weather,no-weather-precip,no-weather-coupled,no-season-look,no-underground-caves,no-caves-lighting). For an individual extra, remove just its name from the trial link. Keep the same ring, place, time, camera and quality. [Low starts](https://arcward.app/?q=low) already skip the group; they are a fallback check, not an enabled laptop benchmark. See the [default policy](../../apps/web/src/skeleton/default-flags.ts) and [flag declarations](../../apps/web/src/flags).

## Evidence against plan §3

All rows below were measured on **one single commit SHA (`9c34effe7`, `origin/main` `2023c93b2`)** on Apple Silicon (`darwin-arm64`, `apple · metal-3`, `timestamp-query: true`, `f16: true`) and Node `v26.8.2` — see [the full hardware & CPU matrix](../log/2026-12-13-perf-5581-m3-living-ring-hardware-matrix.md).

| Gate | Recorded result (`9c34effe7`) | What it establishes |
| --- | --- | --- |
| Hero GPU ≤12 ms at 1440p | [Meadow, cave, storm](../log/2026-12-13-perf-5581-m3-living-ring-hardware-matrix.md): `gpuSum` p50 **9.495, 9.566, 12.819 ms**; p95 **14.229, 19.307, 19.713 ms** (`gpu.frame` p50 7.899, 7.470, 10.780 ms) | Meadow & cave medians pass; **storm median (`12.819 ms`) and all `p95` tails fail** ([#5716](https://github.com/PaulKinlan/ring-world/issues/5716)), driven by `gpu.hero-landmarks` (`1.626–2.566 ms p50`, removed by `no-living-ring` -> `8.450–9.306 ms`). |
| Laptop GPU ≤8 ms | [Meadow & storm `?q=low`](../log/2026-12-13-perf-5581-m3-living-ring-hardware-matrix.md) (`1440×900@2x` -> `1367×854`): `gpuSum` p50 **5.587, 6.365 ms**; `gpu.frame` p50 **4.591, 6.183 ms** (`0` M3 flags active) | Medians pass; confirms `q=low` skips all 10 `living-ring` flags (`sim.tick` drops `0.111–0.174 -> 0.028–0.029 ms`). |
| Fauna ≤0.45 ms hero, <0.15 ms laptop | [Standalone `Pass`](../log/2026-12-13-perf-5581-m3-living-ring-hardware-matrix.md): **0.1738 ms** p50 @ 1440p (`317` drawn), **0.1315 ms** @ 1080p (`171` drawn); **Whole-page `small` highland:** **1.409–1.554 ms** p50 (`p95 2.904 ms`) | Standalone fixture passes; **whole-page `amber-hollow?class=small` misses `0.45 ms` by `3.1–3.45x`** ([#5715](https://github.com/PaulKinlan/ring-world/issues/5715)). |
| Cave lighting ≤0.65 ms hero (raised from 0.35 ms, decision `2026-12-13-m3-cave-lighting-budget`) | [Isolated `CavesLightingPass` @ 1440p](../log/2026-12-13-perf-5581-m3-living-ring-hardware-matrix.md): `sky_shafts_1440p` **0.7232 ms** p50 (`1.1171 ms` p95); `wall_mixed_1440p` **0.6111 ms** p50 | Pre-fix miss ([#5714](https://github.com/PaulKinlan/ring-world/issues/5714)). After PR 5721: **0.3825 ms** (shafts) and **0.6089 ms** (walls) p50 ([post-fix log, PR 5839](https://github.com/PaulKinlan/ring-world/pull/5839)): **pass** against the 0.65 ms budget Paul set on 2026-12-13. Live cave mouth (`#11`) verified active HUD (`Natural Caverns · Sheltered · Headlamp On`). |
| Weather within total GPU budget | [Isolated `WeatherPass`](../log/2026-12-13-perf-5581-m3-living-ring-hardware-matrix.md): **0.1978 ms** p50 @ 1080p, **0.1717 ms** p50 @ 1440p; active `storm-span` downpour `no-m3-8` vs default (`+hero-landmarks` confounded) | Standalone pass passes cleanly (`< 0.20 ms` p50). Opt-ins: `+migration-flocks` **`+0.183 ms`** (`gpu.migration-flocks 0.132 ms`), `+terminator-weather` **`+2.227 ms`**, `+overview-plants` `+1.260 ms gpuSum` (`-0.002 ms gpu.frame`). |
| Simulation tick ≤2 ms | [23-system `stepWorld` (`M3 ON`)](../log/2026-12-13-perf-5581-m3-living-ring-hardware-matrix.md): **0.8766 ms** p50, **1.3795 ms** p95 (`+terminator-weather` **0.8449 / 1.3032 ms**); live browser `sim.tick` **0.111–0.174 ms** p50 | **Pass** across full tick (`fauna 0.0674 ms`, `ecology 0.0010 ms`, `player 1.0907 ms`). |
| Ecology sample <2 µs | [`sampleEcologyInto` (`6008×10`, `32` species)](../log/2026-12-13-perf-5581-m3-living-ring-hardware-matrix.md): **0.0867 µs** bilinear p50 (**0.1373 µs** p95), **0.0640 µs** nearest p50 | **Pass** (`>14x` headroom at `p95`). |
| Fauna tile <1.5 ms | [`placeFaunaCell` (`512 m × 512 m`, `240` cells, `2,946` herds)](../log/2026-12-13-perf-5581-m3-living-ring-hardware-matrix.md): **0.0280 ms** p50, **0.0540 ms** p95 (`0.2644 ms` max) | **Pass** (`>27x` headroom at `p95`). |

Other CPU references: [arch plants](../log/2026-12-09-perf-1415-overview-plants-wasm.md) 14.16 ms normalized, [cave generation](../log/2026-12-11-fix-5123-caves-wasm-timing-flake.md) 0.274–0.284 ms per 18³ chunk at runner factor 1.00, [telescope lookup](../log/2026-12-11-perf-5193-arch-telescope-feature-lookup.md) under 0.05 ms on the UI thread.

## Before closing #4853

- [x] Publish trial links, expected observations and budget evidence.
- [x] [#5581 — hardware](https://github.com/PaulKinlan/ring-world/issues/5581): recorded paired meadow, storm and cave runs on single commit `9c34effe7`, plus winter transitions (`year-scrub` + arch cover, noticing `no-season-look` bypass [#5717](https://github.com/PaulKinlan/ring-world/issues/5717)), `?q=low` skip verification, separate opt-in deltas, verification views, isolated Metal 3 passes, and the three missing §3 CPU measurements; open budget misses filed as [#5714](https://github.com/PaulKinlan/ring-world/issues/5714), [#5715](https://github.com/PaulKinlan/ring-world/issues/5715), [#5716](https://github.com/PaulKinlan/ring-world/issues/5716).
- [x] Record Paul's [choice](../questions/2026-12-11-m3-living-ring-graduation.md): Option A, current High mix ([decision](../decisions/2026-12-13-m3-living-ring-graduation.md), card 2026-12-13 22:26 UTC). Accepted defaults: `fauna`, `ecology`, `weather`, `weather-precip`, `weather-coupled`, `season-look`, `underground-caves`, `caves-lighting`. Kept optional: `migration-flocks`, `terminator-weather`, `overview-plants`, and the tools.
- [x] Cave lighting budget: raised to 0.65 ms by Paul ([decision](../decisions/2026-12-13-m3-cave-lighting-budget.md)).
- [ ] [#5837](https://github.com/PaulKinlan/ring-world/issues/5837): `gpu.sky-flocks` costs 1.8-2.0 ms p50 on default High starts and pushes p95 over 12 ms. Fix and re-measure on hardware before closing #4853.
- [x] [#5582 — Options](https://github.com/PaulKinlan/ring-world/issues/5582): landed in [#5844](https://github.com/PaulKinlan/ring-world/pull/5844) (switches for `fauna`, `weather-coupled`, `weather-precip`, `caves-lighting`, `season-look` in World & Visuals; URL overrides and `?q=low` skips honoured).

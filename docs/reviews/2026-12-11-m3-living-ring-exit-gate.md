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

These are historical measurements from different builds, not a new run on current defaults. GPU results are Apple Metal 3. Pass timings are not whole-frame timings; the CPU rows are separate Node/WASM measurements.

| Gate | Recorded result | What it establishes |
| --- | --- | --- |
| Hero GPU ≤12 ms at 1440p | [Day, dusk, night](../log/2026-12-12-feat-5375-quiet-wonder-core-graduation.md): `gpuSum` p50 11.241, 10.089, 7.372 ms; p95 14.139, 14.585, 8.814 ms | Medians within budget, day and dusk tails above. The off arm removed three features together, not just seasons. |
| Laptop GPU ≤8 ms | [1080p low forest walk](../log/2026-12-11-perf-4722-metal3-scoreboard-v6.md) (1248×702 internal): 6.936 ms p50, 11.051 ms p95 | Low baseline only. Verify enabled features separately. |
| Fauna ≤0.45 ms hero, <0.15 ms laptop | [After culling](../log/2026-12-11-perf-5270-fauna-gpu-budget.md): 0.2117 ms p50 at 1440p (317 drawn), 0.1356 ms at 1080p (171 drawn) | Both pass in this fixture. The old 0.1629 ms laptop result drew 264. |
| Cave lighting ≤0.35 ms hero | [Phase 3](../log/2026-12-11-perf-5271-caves-lighting-quad-normals.md): `sky_shafts_1440p` 0.4219 ms; `wall_mixed_1440p` improved 9.6%, no absolute time reported | **Open miss.** The 0.3429 ms mixed-wall result is 1080p, not hero. |
| Weather within total GPU budget | [Rainstorm pass](../log/2026-12-09-perf-736-render-weather-phase2-metal3.md): 0.3900 ms p50 at 1080p, 0.7315 ms at 1440p | Isolated pass only; check the whole scene in active rain. |
| Simulation tick ≤2 ms | [Fauna](../log/2026-12-11-perf-wasm-sim-fauna-simd.md) 0.1174–0.1867 ms/tick; [sliced ecology](../log/2026-12-09-fix-1765-sim-ecology-guards.md) 0.0116 ms/tick | Component costs, not a total tick. |
| Ecology sample <2 µs | [Season look](../log/2026-12-12-worldgen-season-look.md) 0.094 µs/call; [full ecology grid](../log/2026-12-08-worldgen-ecology-grid.md) 71.8 ms median | Neither measures a single ecology sample. Record it separately. |
| Fauna tile <1.5 ms | [WASM placement](../log/2026-12-09-perf-worldgen-fauna-wasm.md) 0.0852 ms normalized per cell | Pass for the placement kernel. |

Other CPU references: [arch plants](../log/2026-12-09-perf-1415-overview-plants-wasm.md) 14.16 ms normalized, [cave generation](../log/2026-12-11-fix-5123-caves-wasm-timing-flake.md) 0.274–0.284 ms per 18³ chunk at runner factor 1.00, [telescope lookup](../log/2026-12-11-perf-5193-arch-telescope-feature-lookup.md) under 0.05 ms on the UI thread.

## Before closing #4853

- [x] Publish trial links, expected observations and budget evidence.
- [ ] [#5581 — hardware](https://github.com/PaulKinlan/ring-world/issues/5581): record paired meadow, storm and cave runs on one commit, plus winter transitions and arch cover. Verify active passes, save reference views and record the missing CPU measurements. Resolve budget misses or explicitly hold the affected features back.
- [ ] Record Paul's [choice](../questions/2026-12-11-m3-living-ring-graduation.md) for the areas he tried. Distinguish accepted defaults from features deliberately kept optional.
- [ ] [#5582 — Options](https://github.com/PaulKinlan/ring-world/issues/5582): ship each accepted area with the appropriate player controls. The [drawer](../../apps/web/src/options-drawer/preferences.ts) already lists coupled weather and precipitation. Verify off/on after reload, URL overrides and low starts. Link the resulting PRs and decision on #4853 before reporting M3 complete.

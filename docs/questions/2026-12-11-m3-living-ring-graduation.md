# Which M3 "The Living Ring" areas should graduate from feature flags into permanent default-on core?

- Status: open
- Asked: 2026-12-11 by `[antigravity gemini-4-neon-high]` (`worldgen-terrain`), for `#4853` (M3 Exit Gate & Flag Graduation Review)
- Blocks: Final flag-graduation PRs to close `#4853` (existing defaults remain active via `LIVING_RING_DEFAULT_FLAGS` while open)

## Context

The M3 exit gate review (`docs/reviews/2026-12-11-m3-living-ring-exit-gate.md`) summarizes all five M3 areas, real Apple Metal 3 GPU / CPU numbers against Plan §3 budgets, and clickable try-it links:

- **Wildlife & Hybrid Fauna v2** (`fauna`, `ecology`, `migration-flocks`) — <https://arcward.app/?flags=fauna,ecology,migration-flocks>
- **Weather & Terminator Storms** (`weather`, `weather-precip`, `weather-coupled`, `terminator-weather`) — <https://arcward.app/?flags=weather,weather-precip,weather-coupled,terminator-weather>
- **Overview Arch Plants & Year Scrub** (`overview-plants`, `year-scrub`) — <https://arcward.app/?flags=overview-plants,ecology,year-scrub>
- **Underground Caves & Cave Lighting** (`underground-caves`, `caves-lighting`) — <https://arcward.app/?flags=underground-caves,caves-lighting>
- **Arch Telescope, Seed Carrying & Follow-Migration** (`arch-telescope`, `seed-carrying`, `follow-migration`) — <https://arcward.app/?flags=arch-telescope,seed-carrying,follow-migration,fauna,migration-flocks>
- **Baseline without M3** — <https://arcward.app/?flags=no-living-ring>

Right now 10 M3 flags run by default on High-quality desktop starts via `LIVING_RING_DEFAULT_FLAGS` (opt-out `?flags=no-living-ring`), whole-page Metal 3 frame times sit at `3.47–7.95 ms p50` hero (`<= 12.0 ms` budget) and `6.94 ms p50` laptop low (`<= 8.0 ms` budget), and all 4/4 Hybrid Fauna v2 PRs are live on `main`. The seasonal surface look chain (`season-look`: `PR #5240` + `#5250`/`#5254`/`#5256`/`#5259`/`#5260`) is staged and still landing.

## Options

a) **Graduate the 4 ready core areas + Arch Telescope & Seed Carrying now (recommended).** Promote wildlife/fauna v2, weather/terminator storms, overview arch plants, underground caves, `arch-telescope`, and `seed-carrying` into permanent default-on core with clean Options toggles; keep `season-look` (until its PR chain finishes landing and passes Metal 3 QA), `year-scrub`, and `follow-migration` opt-in / in Options.
b) **Graduate only the 10 already-default-on `LIVING_RING_DEFAULT_FLAGS` areas now.** Promote wildlife, weather, overview plants, and underground caves into permanent core with Options toggles, and keep `arch-telescope`, `seed-carrying`, `follow-migration`, `year-scrub`, and `season-look` behind flags until a separate interactive-tools review.
c) **Wait for `season-look` and the paired Metal 3 A/B bench before graduating anything.** Keep `LIVING_RING_DEFAULT_FLAGS` as-is until the `season-look` PR chain merges and the paired whole-page `M3 on` vs `?flags=no-living-ring` Metal 3 probe is posted on `#4853`, then graduate all 5 M3 areas in one sweep.
d) **Hold graduation and trim specific areas first.** Keep everything behind flags while addressing `render-caves-lighting` 1440p worst-case (`0.52 ms` vs `0.35 ms` target) and `render-fauna` 1080p laptop density (`0.163 ms` vs `0.15 ms` target) before promoting M3 into core.

## Recommendation

a). All four core M3 areas plus `arch-telescope` and `seed-carrying` are built, deterministic, and within whole-page Metal 3 budgets (`3.47–7.95 ms` hero, `6.94 ms` laptop), and keeping `season-look` gated until its PR chain lands avoids holding finished M3 work behind an in-flight visual layer. The paired Metal 3 A/B bench will still run before `#4853` closes.

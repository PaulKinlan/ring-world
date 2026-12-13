# Post-Fix Apple Metal 3 Verification & `/benchmarks` Refresh Log (`#5833`)

- **Date:** 2026-12-13
- **Issue:** `#5833` (`Refs #4853`)
- **Measured Commit (`origin/main`):** `1d59114ce` (`darwin-arm64`, headless Chromium, `apple · metal-3`, `isSoftwareAdapter: false`, unquantized WebGPU timestamps)

## 1. Whole-Page Apple Metal 3 Results (`1d59114ce`)

| Scenario | URL & Flags | Settled Canvas | `gpu.frame` `p50 / p95` (ms) | `gpuSum` `p50 / p95` (ms) | `render.frame` `p50` (ms) | `sim.tick` `p50` (ms) | Page / WebGPU Errors |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| **Meadow High** | `/r/amber-hollow?class=great&t=0.35&q=high` | `2560×1440` | `8.164 / 12.060` | `11.257 / 17.961` | `1.551` | `0.212` | `0` (`dev` `/sw.js` MIME notice only) |
| **Storm High** | `/r/storm-span?class=small&t=0.35&q=high` | `2560×1440` | `9.005 / 11.127` | `10.859 / 13.911` | `1.519` | `0.154` | `0` |
| **Cave High** | `/r/amber-hollow?class=great&t=0.35&q=high&flags=underground-caves,caves-lighting` | `2560×1440` | `7.753 / 9.415` | `9.371 / 11.903` | `1.424` | `0.182` | `0` |
| **Small Ring Fauna** | `/r/amber-hollow?class=small&t=0.35&q=high&flags=fauna,ecology` | `2560×1440` | `7.350 / 8.875` | `10.598 / 13.154` | `1.606` | `0.168` | `0` |
| **Meadow Laptop Low** | `/r/amber-hollow?class=great&t=0.35&q=low` | `2160×1350` | `6.031 / 7.002` | `6.927 / 9.082` | `1.018` | `0.094` | `0` |
| **Storm Laptop Low** | `/r/storm-span?class=small&t=0.35&q=low` | `2160×1350` | `6.296 / 9.607` | `8.077 / 11.026` | `1.119` | `0.090` | `0` |
| **Digging High** | `/r/amber-hollow?class=great&t=0.35&q=high&flags=digging` (`Q` + 3 carves) | `2560×1440` | `7.985 / 13.005` | `11.102 / 16.965` | `1.476` | `0.197` | `0` |
| **Sidekick High** | `/r/amber-hollow?class=great&t=0.35&q=high&flags=sidekick` | `2560×1440` | `6.942 / 8.714` | `9.646 / 12.512` | `1.453` | `0.184` | `0` |

## 2. Isolated Pass Re-Checks (`packages/render`, `apple · metal-3`, `f16=true`, `software=false`)

- **`HeroLandmarksPass` (`#5716`):** `1080p high` (`17` drawn, `6` calls): **`0.0641 ms p50` / `0.1410 ms p95`** (Storm whole-page `gpuSum p50` dropped **`12.819 ms -> 10.859 ms`**).
- **`FaunaPass` (`#5715`):** `1920x1080` laptop **`0.1333 ms p50`**; `2560x1440` hero **`0.2907 ms p50`**; `hero-dense` **`0.1330 ms p50`** (`<= 0.45 ms` hero budget).
- **`CavesLightingPass` (`#5714`):** `sky_shafts_1440p` coalesced **`0.3825 ms p50`** (`halfRes=true` standalone `0.4329 ms`); `wall_mixed_1440p` `halfRes=true` **`0.6089 ms p50`** (full-screen `rgba16float` blend floor documented in `#5714`).

## 3. Open `found` Issues Filed (`1d59114ce`)

- **`#5837`** — `gpu.sky-flocks` consumes `1.791 ms` (`meadow`), `1.956 ms` (`storm`), `1.681 ms` (`cave`), `1.757 ms` (`digging`) `p50` (up to `2.950 ms p95`) on default `1440p` High starts via `living-explore`, pushing `gpuSum p95` above `12.0 ms`.
- **`#5838`** — `storm-laptop-low` (`2160×1350` `?q=low`) measures `gpuSum p50 = 8.077 ms` (`gpu.resolve = 1.193 ms`, `gpu.shadows = 0.920 ms`, `gpu.terrain = 2.440 ms`).

## 4. Verification

- Phase-A Metal 3 checks complete on `1d59114ce`.
- Synced `PR #5839` with `origin/main` `72f81bc7e` (all Wave 42 landings complete: `#5582`/`#5844`, `#5829`–`#5832`, `#5851`/`#5862`, `#5838`/`#5850`, `#5834`/`#5835`), verified `pnpm --filter @arcward/tool-bench export:public` reports **`0 / 164` unbounded WASM linear memories** (`36.75 MiB` single-instance cap across `588` initial pages), and linked Paul's accepted decision ([`2026-12-13-m3-living-ring-graduation.md`](../decisions/2026-12-13-m3-living-ring-graduation.md)) in [`2026-12-11-m3-living-ring-exit-gate.md`](../reviews/2026-12-11-m3-living-ring-exit-gate.md).
- Final post-Wave-42 live Metal 3 re-capture + final `docs/perf/public-benchmarks-snapshot.json` refresh + `pnpm check --strict` held in Draft pending `#5854` (`bench:logic`) landing and `[chromium-slot]` turn.

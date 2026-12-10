# 2026-12-10 — `fix-4688-rule9-render-gpu-caps` (`Closes #4688`)

- **Tool / Model:** Antigravity (`render-post`, `gemini-4-neon-high`)
- **Issue:** Closes `#4688`
- **Branch:** `antigravity/fix-4688-rule9-render-gpu-caps` (off `origin/main` `d21ce7f2e`)

## Root Cause

During parallel Chromium WebGPU runs under `pnpm check` (e.g., on PR `#4681`), `packages/render/src/lagoon-manta/pass.browser.test.ts:542` failed its tight `0.5 ms` hardware GPU `p50` assertion (`expected 0.951208 to be less than 0.5`), even though clean isolated Apple Metal 3 runs measure `~0.1086 ms` (`#4688`, same failure class as `#4668` / PR `#4669` for `space-tethers` and `sea-phosphor`).

A full audit of all `packages/render/src/**/*.browser.test.ts` GPU `timestamp-query` `p50` assertions uncovered **42** untouched pass browser tests with hardware GPU `p50` caps `< 1.0 ms` (`0.12 ms` to `0.80 ms`), including:
1. **Direct `< 10x` violations of the file's own documented budget or missing Rule-9 headroom (8 files):**
   - `warp-streaks` (`0.12 ms` = `1x` of `<= 0.12 ms` budget -> `1.2 ms`)
   - `landing-beacons` (`0.60 ms` = `4x` of `< 0.15 ms` -> `1.5 ms`)
   - `rim-spires` (`0.60 ms` = `4x` of `<= 0.15 ms`, measured `0.187 ms` standalone -> `2.0 ms`)
   - `starship-docks` (`0.80 ms` = `4x` of `<= 0.20 ms` -> `2.0 ms`)
   - `rim-aurora` (`0.60 ms` = `4x` of `<= 0.15 ms` 8-curtain stress, measured `0.404 ms` standalone -> `5.0 ms`)
   - `rim-lightning` (`0.60 ms` with no budget comment, measured `0.201 ms` standalone -> `2.5 ms`)
   - `valley-inversion` (`0.60 ms` = `6x` of `< 0.10 ms` standalone -> `1.5 ms`)
   - `halo-sundogs` (`0.50 ms` = `7.1x` of `< 0.07 ms` standalone, measured `0.179 ms` standalone -> `2.0 ms`)
2. **Primary `#4688` failure (`lagoon-manta`) + 33 sibling `< 1.0 ms` standalone GPU `timestamp-query` tests:**
   - Standard Chromium WebGPU `timestamp-query` quantizes timestamps to `0.100 ms` (`100 µs`), giving standalone 1080p render-pass tests a `~0.10–0.25 ms` quantized standalone floor (even when the real coalesced GPU cost is `< 0.05–0.08 ms`) and allowing parallel Chromium GPU preemption spikes up to `~0.95 ms` during `pnpm check`.
   - Raised every hardware GPU `p50` cap to `10x` of the standalone 1080p budget per `AGENTS.md` Rule 9 (`1.2 ms` to `5.0 ms`, `>= 1.2 ms` across all 42 files), preserving both the real coalesced and standalone hardware budgets in comments, preserving all `console.log`/`console.info` `p50`/`p95` printouts, and keeping the `25.0 ms` software WebGPU branch (also adding the `25.0 ms` software branch to `lagoon-turtles` instead of skipping software adapters).

## Files Changed (`43` total; zero overlap with open PRs)

- `packages/render/src/{blossom-drift,brash-ice,canopy-mist,canyon-swifts,cliff-spray,cloud-virga,craft-sonic-cone,geothermal-plumes,glacier-calving,gorge-spraybows,halo-sundogs,iceberg-drift,kelp-forest,lagoon-manta,lagoon-shafts,lagoon-turtles,landing-beacons,langmuir-foam,meadow-butterflies,meadow-fireflies,noctilucent-clouds,ocean-albatross,ocean-dolphins,ocean-spouts,reef-jellyfish,reef-shoals,rim-aurora,rim-lightning,rim-meteors,rim-spires,river-dragonflies,river-rapids,salt-mirage,sand-devils,sea-smoke,sky-riders,starship-docks,thermal-eagles,valley-inversion,warp-streaks,wind-ribbons,wingtip-trails}/pass.browser.test.ts`
- `docs/log/2026-12-10-fix-4688-rule9-render-gpu-caps.md`

## Verification

### Off-GPU Checks (draft push / Part-1 audit)
- `./node_modules/.bin/biome check packages/render/src/`: **1,089 files checked in 592 ms, 0 fixes applied**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 repo checks PASS**
- Automated scan across all `packages/render/src/**/*.browser.test.ts`: **0 remaining GPU `p50` assertions `< 1.0 ms`**; **0 `#8544` IP hits**; **0 overlap with open PRs**

### Real Apple Metal 3 GPU Verification (`[gpu-lock]` pending)
- Pending `[gpu-lock]` turn for full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (which executes the full `@arcward/render` Chromium WebGPU suite including all 42 updated `.browser.test.ts` files).

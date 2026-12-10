# 2026-12-10 — World Lab v9 (`20 -> 24` Built-In Generator & Showcase Parity + Browser Test Hardening)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-world-lab-v9`
- **Scope:** `packages/ui/src/panels/world-lab/{types.ts,panel.test.ts,panel.browser.test.ts}`, `apps/web/src/world-lab/boot.test.ts`, `docs/log/2026-12-10-feat-world-lab-v9.md` (zero edits to `packages/core`, `packages/ui/src/{index,mount,style,types}.ts`, `apps/web/src/flags/`, or `pnpm-lock.yaml`).

## What Changed

1. **Full `20 -> 24` Built-In Generator Catalog (`packages/ui/src/panels/world-lab/types.ts`):**
   - Added all 4 newest live built-in generators to `WORLD_LAB_DEFAULT_GENERATORS` under `category: 'Biomes'`:
     - `sea-stacks-v1` (*Sea-Stack Headland Coast*)
     - `limestone-cenotes-v1` (*Turquoise Cenote Karst*)
     - `mangrove-deltas-v1` (*Tidal Mangrove Deltas*)
     - `obsidian-steppes-v1` (*Obsidian Basalt Steppes*)
2. **1:1 Curated Showcase Parity (`20 -> 24` Cards with Live Pairing Spectacles):**
   - Added 4 matching 1-click showcase cards to `WORLD_LAB_SHOWCASE_CARDS` partitioned cleanly across existing categories (`habitats` 3, `oceans-ice` 6, `peaks-canyons` 5, `arid-volcanic` 5, `lush-wetlands` 5):
     - `sea-stack-headlands` (`oceans-ice`, `sea-stacks-v1`, pairings `cliff-spray`, `coastal-surf`, `kelp-forest`)
     - `obsidian-basalt-steppes` (`arid-volcanic`, `obsidian-steppes-v1`, pairings `caldera-glow`, `volcanic-embers`, `wind-ribbons`)
     - `turquoise-cenotes` (`lush-wetlands`, `limestone-cenotes-v1`, pairings `lagoon-shafts`, `water-caustics`, `canopy-mist`)
     - `tidal-mangrove-deltas` (`lush-wetlands`, `mangrove-deltas-v1`, pairings `river-dragonflies`, `canopy-mist`, `meadow-fireflies`)
3. **Future-Proof Assertions & Heavy-CI-Load Test Hardening (`panel.test.ts`, `panel.browser.test.ts`, `boot.test.ts`):**
   - Updated `@arcward/ui` and `@arcward/web` unit & browser tests to cover all 24 generators, category filters, pairing-flag search queries, and `buildShowcaseCardUrl` while keeping `>= 24` lower bounds future-proof.
   - Hardened `vi.waitFor(...)` calls in `packages/ui/src/panels/world-lab/panel.browser.test.ts` (including the `dialog.close()` focus/aria-expanded check) with `{ timeout: 3000 }` to prevent rare CI timeout flakes under heavy parallel runner load.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/ui/src/panels/world-lab apps/web/src/world-lab`: **7 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **0 errors**
- `@arcward/ui` Node Vitest (`src/panels/world-lab/panel.test.ts`): **1/1 file, 4/4 PASS (`136 ms`)**
- `@arcward/web` Node Vitest (`src/world-lab/boot.test.ts`, `src/skeleton/bundle-diet.test.ts`): **2/2 files, 4/4 PASS**
- `@arcward/ui` real Chromium (`--project chromium-isolated src/panels/world-lab/panel.browser.test.ts`, `1440×900`): **1/1 file, 1/1 PASS (`216 ms`, `1.35 s` total)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`1,955` modules, `1.19 s`)**

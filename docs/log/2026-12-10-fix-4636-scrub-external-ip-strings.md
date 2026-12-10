# 2026-12-10 — `#4636` Scrub Remaining `#8544` External IP Strings Across Craft, Flight & Sky Modules (`Closes #4636`, `Refs #331`)

**Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
**Branch:** `antigravity/fix-4636-scrub-external-ip-strings`
**Issue:** `#4636` (`Closes #4636`, `Refs #331`)

## Summary

Replaced remaining `#8544` external IP terms (`Kzin`, `Kzinti`, `kzin-wing`, `Larry Niven`, `Niven`, `Cat-Folk`, `No Man's Sky`, `scrith`, and external `"Ringworld"` phrasing in craft/flight/sky UI copy, flag descriptions, WGSL/TS comments, and tests) with original Arcward terminology (`Arcward Flycycle`, `Ringwing`, `Sky-Glider`, `Ring-Crested Sky-Rider`, `Pulse-Boost Ship`, `Great Ring`, `ring habitat`, `super-tensile hull`), while keeping all `?flags=<name>` query keys and persisted `localStorage` storage keys backwards-compatible:

- **Boost Router (`apps/web/src/{flags/boost-router,boost-router/model,boost-router/ui}.ts`):** `'Kzinti Flycycle'` -> `'Arcward Flycycle'`, `'Ship & Kzinti Flycycle'` -> `'Pulse-Boost Ship & Arcward Flycycle'`.
- **Flight Trials (`apps/web/src/{flags/flight-trials,flight-trials/courses}.ts`):** `task: 'feat-ring-kzinti-flight-trials'` -> `'feat-ring-flight-trials'`, course `'kzinti-sky-glider-climb'` / `'Kzinti Sky-Glider Thermal Climb'` -> `'sky-glider-climb'` / `'Sky-Glider Thermal Climb'`.
- **Sky Patrol, Sky Trails & Sky Riders (`apps/web/src/flags/sky-{patrol,trails,riders}.ts`, `apps/web/src/sky-patrol/**`, `apps/web/src/sky-trails/traffic.ts`):** `'kzin-wing'` / `'Kzin-Wing'` -> `'ringwing'` / `'Ringwing'`, `'Kzinti glider'` -> `'Sky-Glider'`, `'Larry Niven Ringworld Cat-Folk Sky-Rider'` -> `'Ring-Crested Sky-Rider'`.
- **Flight Showcase, Flag Hub & Boost Overdrive (`apps/web/src/flags/{ringworld-flight,rim-spires,boost-overdrive,starship-docks}.ts`, `apps/web/src/ringworld-flight/compose.ts`, `apps/web/src/flag-hub/presets.ts`, `packages/ui/src/panels/flight-overdrive/panel.ts`):** `'Niven Ringworld & No Man’s Sky'` -> `'Great Ring & Pulse-Boost Ship'`, `'No Man's Sky-style'` -> `'Pulse-Boost'`.
- **Render Passes (`packages/render/src/{craft/craft.wgsl,starship-docks/**,sky-riders/**,rim-spires/**,shadow-squares/**}`):** scrubbed `Niven`, `Cat-Folk`, `No Man's Sky`, and `scrith` from TS/WGSL comments, test names/seeds (`'niven-*'` -> `'great-*'`, `greatNivenRing` -> `greatScaleRing`), and pass headers (`shadow-squares/pass.ts` feeds `README.md`).
- **`README.md`:** regenerated via `pnpm --filter @arcward/web flags:doc` (`4/4` PASS).

## Off-GPU Verification

- `git grep -n -i -E "(kzin|kzinti|cat-folk|catfolk|no man's sky|nms-style|larry niven|niven|scrith)"` across `README.md`, `apps/web/src/`, `packages/ui/src/panels/flight-overdrive/`, and `packages/render/src/{craft,rim-spires,shadow-squares,sky-riders,starship-docks}/`: **`0` hits (`CLEAN_ZERO_HITS`)**
- `pnpm --filter @arcward/web lint` (`881` files) & `typecheck`: **PASS**
- `pnpm --filter @arcward/ui lint` (`251` files) & `typecheck`: **PASS**
- `pnpm --filter @arcward/render lint` (`1134` files) & `typecheck`: **PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/{boost-router/model,flight-trials/flight-trials,sky-patrol/{projection,simulation,boot},sky-trails/trails,ringworld-flight/ringworld-flight,flag-hub/catalog,skeleton/flags-doc}.test.ts`: **PASS (`9/9` files, `47/47` tests)**
- `pnpm --filter @arcward/ui exec vitest run --project node src/panels/flight-overdrive/flight-overdrive.test.ts`: **PASS (`1/1` file, `4/4` tests)**
- `pnpm --filter @arcward/render exec vitest run --project node src/{rim-spires,shadow-squares,sky-riders,starship-docks}/pass.test.ts`: **PASS (`4/4` files, `24/24` tests)**
- `node --experimental-strip-types tools/check/src/cli.ts`: **all `17` repo checks PASS**
- `pnpm --filter @arcward/web build`: **PASS (`built in 1.40s`)**
- Final `[gpu-lock]` `pnpm check` after merging `origin/main` (incl. `#4635`, `#4628`, `#4639`, `#4632`, `#4634`, `#4631`, `#4613`):
  - `repo checks`: **`17/17` PASS** (`2.3 s`)
  - `typecheck, lint, Node tests, and build (affected)` (`10/10` in `13.9 s`):
    - `@arcward/ui`: `lint` (`251` files), `typecheck`, `test:node` **`62/62` files `299/299` tests PASS**
    - `@arcward/web`: `lint` (`892` files), `typecheck`, `build` (`3.42 s`), `test:node` **`248/248` files `1436/1436` tests PASS**
    - `@arcward/render`: `lint` (`1134` files), `typecheck`, `test:node` **`292/292` files `2024/2024` tests PASS**
  - `browser tests (@arcward/render, @arcward/ui, @arcward/web)` (`3/3` in `54.8 s`):
    - `@arcward/ui:test:browser`: **`50/50` files, `271/271` tests PASS**
    - `@arcward/render:test:browser`: **`177 passed | 1 skipped (178)` files, `524 passed | 1 skipped (525)` tests PASS** (`1` pre-existing skip in `screenshots.browser.test.ts`)
    - `@arcward/web:test:browser`: `chromium-isolated` **`90/90` files `238/238` tests** + `chromium` (`vitest.copy.config.ts`) **`22 passed | 1 skipped (23)` files `71 passed | 2 skipped (73)` tests PASS**
  - **`pnpm check passed on 72056b156 in 72 s`** (and cached `pnpm check` re-verified on final log commit HEAD)

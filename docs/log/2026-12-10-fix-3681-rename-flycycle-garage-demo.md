# 2026-12-10 — Rename `demos/kzinti-flycycle-garage` -> `demos/flycycle-garage` (`Closes #3681`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/fix-3681-rename-flycycle-garage-demo`

## Changes Made

1. **Renamed demo folder (`git mv`):**
   - `demos/kzinti-flycycle-garage/` -> `demos/flycycle-garage/` (`index.html`, `main.ts`, `physics.ts`, `physics.test.ts`, `README.md`).
2. **Removed external IP / other-works references inside demo & index:**
   - Replaced `"Kzinti Flycycle"` / `mountKzintiGarage` / `kzinti-flycycle-garage` with `"Arcward Flycycle"` / `mountFlycycleGarage` / `flycycle-garage` across `demos/flycycle-garage/{README.md,index.html,main.ts,physics.ts,physics.test.ts}` and `demos/README.md`.
   - Removed `"No Man's Sky-style"` / `"NMS-Style"` and `"Ringworld"` phrasing in `demos/flycycle-garage/README.md` and `demos/flycycle-garage/physics.ts` (`pulse-boost` / `ring`).
3. **Note on repo-wide `grep -rni kzin`:**
   - `0` references remain anywhere in `demos/` (`demos/flycycle-garage/`, `demos/README.md`), `packages/` (apart from the negative forbidden-list assertion in `packages/worldgen/src/lore/lore.test.ts:173`), or `tools/`.
   - Outside `#3681`'s scope (`apps/web/src/{boost-router,flight-trials,sky-patrol,sky-trails}/` and root `README.md`), pre-existing `kzin`/`kzinti` references remain untouched for `#331` / `#8544` cleanup.

## Verification

- `./node_modules/.bin/tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --allowImportingTsExtensions --skipLibCheck demos/flycycle-garage/physics.ts demos/flycycle-garage/main.ts demos/flycycle-garage/physics.test.ts`: `EXIT=0` (`0` errors).
- `pnpm exec vitest run --dir demos/flycycle-garage physics.test.ts`: `1/1` file, `5/5` tests passed (`530ms`, `evaluateCraftEnvelope=0.00265 ms/call`, `factor=1.00`).
- `grep -rni -E "kzin|no man|nms|ringworld" demos/flycycle-garage/ demos/README.md`: `0` hits.
- Final commit also verified with `pnpm install --frozen-lockfile && pnpm check` (exact `pnpm check passed on <short sha>` recorded on board report).

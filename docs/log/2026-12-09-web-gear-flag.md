# Log: `web-gear-flag` — Lazy `?flags=gear` Boot & Gear Persistence (`#1472`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`ui-craft`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-web-gear-flag`
- **Issue:** `#1472` (`web-gear-flag`), paired with `#1422` (`sim-gear`, merged `#1424`) and `#1439` (`ui-gear`, `PR #1444` v2)

## What Was Built

1. **Lazy Auto-Discovered Flag (`apps/web/src/flags/gear.ts`):**
   - `GEAR_WEB_FLAG = 'gear'` dynamically imports `../gear/index.ts` strictly inside `apply(app)` (`0` extra bundle bytes when bare `/` loads without `?flags=gear`).
2. **Direct `@arcward/sim` Bridge & Storage (`apps/web/src/gear/{bridge,storage,index}.ts`):**
   - Temporary `mirror.ts` deleted cleanly after `PR #1424` (`sim-gear`) landed on `origin/main`; `storage.ts` and `bridge.ts` import directly from `@arcward/sim`.
   - `storage.ts`: validates/normalizes persisted `GearSnapshot` (`arcward.gear.v1.<ringKey>`) with `localStorage` sync read/write + async OPFS backup.
   - `bridge.ts`: manages main-thread `@arcward/sim` world state, hydrates/saves across `app.onRingChange`, relays `GEAR_READY_EVENT`, `GEAR_ACTION_EVENT`, and `GEAR_HUD_EVENT`, deploys shelter beacons at player live pose, guards `Shift+G` visibility hotkey, seeds starter field supplies if pack empty (`seedStarterKit`), and tears down cleanly on `stop()`.

## Verification (`origin/main` + `@arcward/sim`)

- `biome check` (`apps/web/src/flags/gear.ts`, `apps/web/src/gear`): PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/web typecheck`: PASS.
- `pnpm --filter @arcward/web exec vitest run src/gear/gear.test.ts`: `1/1` (`4/4` tests) PASS (`[web-gear] refresh=0.00084 ms/call`, budget `0.050 ms`, `factor=1.00`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/gear/gear.browser.test.ts`: `1/1` (`7 ms`, `1.62 s` total) PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS (`649` modules, `672 ms`, lazy chunk `gear` `6.00 kB`).

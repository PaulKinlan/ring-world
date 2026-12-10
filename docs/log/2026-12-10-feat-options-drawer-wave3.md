# 2026-12-10 — Unified Options Drawer Wave 3: Ring-Native Travel Mechanics & Ring Travel Pack (`#173`, `#2219`)

**Tool / Model:** `[antigravity gemini-4-neon-high]` (`@light`)
**Branch:** `antigravity/feat-options-drawer-wave3`
**Refs:** `#173`, `#2219`, decision `2026-12-09-graduate-flags-to-core-with-options`

## What changed

Strict 4-file scope (`apps/web/src/options-drawer/*` + `docs/log/*`; zero edits to `README.md`, `packages/*`, `apps/web/src/flags/*`, or `pnpm-lock.yaml`):

1. **`apps/web/src/options-drawer/preferences.ts`**
   - Added the 4 missing `#173` Ring-Native Travel Mechanics to `OPTION_TOGGLE_CATALOG` under `'craft-exploration'` (`47 -> 51` frozen entries; `world-visuals`: 9, `craft-exploration`: 31, `audio-captions`: 6, `hud-comfort`: 5), preserving `0` duplicate IDs/flags, exact live-vs-reload fidelity (`applyMode: 'live'`, `configure: undefined`), and `#8544` IP cleanliness:
     - `chord-drive` (`Sub-Orbital Chord Drive`, `defaultOn: true`, `applyMode: 'live'`, `shortcut: 'G / H'`)
     - `coriolis-hops` (`Coriolis Hops & Effective Gravity`, `defaultOn: false`, `applyMode: 'live'`, `shortcut: 'Alt+Shift+\\'`)
     - `rim-ascender` (`Rim-Wall Ascender & Sky-Track`, `defaultOn: false`, `applyMode: 'live'`, `shortcut: "Alt+Shift+'"`)
     - `hydro-skimmer` (`River Hydro-Skimmer & Cascade`, `defaultOn: false`, `applyMode: 'live'`, `shortcut: 'Alt+Shift+Home'`)
   - Exported frozen 6-tuple `RING_TRAVEL_PACK_FLAGS` (`['chord-drive', 'coriolis-hops', 'rim-ascender', 'ring-thermals', 'hydro-skimmer', 'craft'] as const`) plus pure helpers:
     - `setRingTravelPackEnabled(prefs, enabled = true)`
     - `countRingTravelPackEnabled(prefs, urlRequested, activeAppFlags)`
     - `isRingTravelPackEnabled(prefs, urlRequested, activeAppFlags)`
2. **`apps/web/src/options-drawer/boot.ts`**
   - Added `toggleRingTravelPack(enabled?: boolean): boolean` on `OptionsDrawerController`, mirroring `toggleFieldPack`: persists overrides to `arcward.options.v1`, toggles registered `apply()`-only travel flags live, gracefully skips unregistered in-flight flags (such as `hydro-skimmer` before its web bridge lands) without throwing or queueing reloads, queues reload only when disabling boot-loaded flags in `app.flags`, and emits `obs.event('options.ring-travel-pack', { enabled, liveCount })`.
   - Added one-click **`Ring Travel Pack (All 6)`** button (`data-role="ring-travel-pack-toggle"`) right next to `Field Pack (All 10)` and `Reset to Core Defaults` in the Options Drawer header toolbar, with live active count badge (`data-role="ring-travel-pack-count"`, e.g. `3/6` -> `6/6` -> `0/6`), `aria-pressed` state, descriptive `aria-label`, and WCAG 2.2 AA / `forced-colors: active` pressed badge styling.
   - Cleaned up `ringTravelPackBtnRef` and `ringTravelPackBadgeEl` on `stop()`.
3. **`apps/web/src/options-drawer/options-drawer.test.ts`**
   - Verified `RING_TRAVEL_PACK_FLAGS` immutability, exact 6-tuple order, live-vs-reload fidelity, shortcuts, search/filter matching, `#8544` IP cleanliness, pure pack helpers (`setRingTravelPackEnabled`, `isRingTravelPackEnabled`, `countRingTravelPackEnabled`, URL `no-<flag>` opt-outs, `no-chord-drive` reload list), one-click toolbar button & badge updates (`3/6 -> 6/6 -> 5/6 -> 6/6 -> 0/6 -> 3/6`), graceful skipping of unregistered `hydro-skimmer`, `Reset to Core Defaults` restoration, post-`stop()` safety, and Rule-9 CPU budget.

## Verification & Measurements

- **Biome lint (`apps/web/src/options-drawer/`):** `3` files clean (`0` errors, `0` warnings).
- **Typecheck (`@arcward/web`):** `tsc --noEmit` (`tsconfig.json` + `tsconfig.node.json`) PASS (`0` errors).
- **Targeted Node tests (`options-drawer.test.ts --repeats 10`):** `1/1` file, `6/6` tests ×11 runs PASS in `862 ms`.
- **Rule-9 `measureBudget` (`filterOptionCatalog` + `countOptionsByCategory` + `countRingTravelPackEnabled`, 11 queries × 400 iters, 5 rounds):**
  - `normalised = 0.00453–0.00505 ms/call` (`raw = 0.00453–0.00505 ms`, `factor = 1.00`, budget `< 0.10 ms` real / `< 1.0 ms` `10x` CI cap).
- **Off-GPU `pnpm check --browser=none --no-shared-browser`:** PASS in `11 s` (`17/17` repo checks `2.6 s`, `4/4` affected `@arcward/web` tasks `7.2 s`: `lint` `955` files clean, `typecheck` PASS, `build` PASS, `test:node` `265/265` files / `1,510/1,510` tests PASS; `PATH_LEAK=0`, `IP_LEAK=0`).
- **Full GPU `pnpm check` (`pnpm install --frozen-lockfile --prefer-offline` on `b2b29abd3`, `origin/main` merged):**
  - **`pnpm check passed on b2b29abd3 in 55 s`** (`17/17` repo checks `2.7 s`, `4/4` affected `@arcward/web` tasks PASS: `lint`, `typecheck`, `build`, `test:node` `265/265` files / `1,510/1,510` tests; uncached `@arcward/web:test:browser` PASS in `43.0 s`: `chromium-isolated` `93/93` files / `242/242` tests + `vitest.copy.config.ts` `22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests).

# 2026-12-14 — Wave 50 `web-survival-start` (#5967)

- **Branch:** `antigravity/feat-5967-web-survival-start` (Draft PR `#6061`)
- **Issue:** `#5967` (Design 75 sections 3–12, 22, 27, 31)
- **Flag:** `?flags=survival` (`apps/web/src/flags/survival.ts`)
- **Status:** Part-1 off-GPU audit passed (`0deb30c26`); Part-2 Metal 3 Chromium verification active under `[chromium-slot]`.

## Architecture & Changes

1. **Zero Explore-mode cold overhead (`apps/web/src/flags/survival.ts`):**
   - Keeps `?flags=survival` completely lazy-loaded (`applyMode: 'live'` compatible, with no pre-boot `configure()` hook). Explore mode loads `0` survival modules, adds `0` DOM nodes, and incurs `0` per-frame overhead.
   - Added `openSurvivalRenderPort(app)` inside `apply(app)`, creating a `MessageChannel` and sending `{ __arcwardSurvivalPort: true, port }` via `app.render?.send` to the `'render'` worker so `SurvivalCuesPass` updates screen-space cues lazily both at boot and on live toggle.
2. **Modular `apps/web/src/survival/` layer (`< 600` LOC per new `.ts` module):**
   - `types.ts` (shared state, HUD snapshot, and runtime interfaces)
   - `content-catalog.ts` (registers `@arcward/content` items/recipes cleanly via `ensureSurvivalContentCatalog()`, retiring legacy builtin survival placeholders)
   - `save-store.ts` (isolated `arcward.survival.save.v1.<scopeKey>` per-ring saves and `arcward.survival.prefs.v1` preferences; shared-world `/w/` detection via `isSharedWorldPath`)
   - `helpers.ts` (`safeDeltaS` ring wrap distance/bearing helpers and `computeDroppedPackMarker` using `deltaPosS(a, b, C)` from viewer to dropped pack)
   - `render-bridge.ts` (main-thread-to-render-worker `SurvivalCuesPass` bridge)
   - `events.ts`, `actions.ts`, `hud-payload.ts`, `world-adapter.ts` (camp placement, blackout/wake at camp never in place, `<= 8 m` dropped-pack pickup, `sectorDangerAt` sector danger rating + Step 3 `survey-lens` edibility/water safety telemetry, `timeToDawnS` stop-at-camp suggestion, `visibilityState === 'hidden'` pause per SM4, and `Channel.on('craft' | 'survey', fn)` listener wiring)
   - `check-panel.ts` (`[data-survival-check-dialog="true"]`, camp storage via `storeItemInCamp`, crafting, and survival meters with `var(--aw-z-hud-pill, 15)` / forced-colors system tokens)
   - `overlays.ts` (mode entry offers in `[data-panel="ring-picker"]` new-ring menu and `dialog.aw-opt-dialog` / `[data-panel="options"]` Settings — never on the initial landing screen; queued shared-world `/w/` per-player switch; three one-time hints `check-yourself`, `make-camp`, `danger-rating`; compass + map dropped-pack markers; survey danger readout in `[data-panel="survey-readout"]`; `var(--aw-z-hud-popover, 50)`)
   - `boot.ts` (runtime coordinator and poll loop)
3. **Storage Registry & Legacy Cleanup:**
   - Registered `'survival-save'` (`arcward.survival.save.v1.`, `kind: 'world'`, `perRing: true`) and `'survival-prefs'` (`arcward.survival.prefs.v1`, `kind: 'settings'`) in `apps/web/src/save-registry/stores.ts`.
   - Deleted legacy Wave 20 respawn-in-place / placeholder modules: `apps/web/src/survival/progression.ts`, `apps/web/src/survival/progression.test.ts`, `apps/web/src/survival/field-hud.ts`, and `apps/web/src/survival/survival-loop.browser.test.ts`.
4. **Tests Added & Updated:**
   - `apps/web/src/survival/survival-flow.browser.test.ts`: Chromium E2E flow covering mode entry points, make camp, blackout/wake at camp, compass + map dropped-pack marker, fetch pack, survey danger rating, stop-at-camp prompt, three one-time hints, and shared-world `/w/` queued switch.
   - `apps/web/src/survival/survival-start.test.ts`: Node unit/integration tests covering save isolation, SM4 tab-hidden pause, wrap-safe compass bearing (`45 deg`, `141 m`), render-worker pass integration, and a 60-minute simulated Expedition against Design 75 §12 pacing goals.
   - `apps/web/src/survival/boot.test.ts`: Updated off deleted `progression.ts` and benchmarked real poll budget.

## Budgets, Measurements & Telemetry

- **`sampleNow` real poll budget (`boot.test.ts` via `@arcward/perfkit` `measureBudget`, Node run `03:00:04`):**
  - `[web-survival-start] sampleNow: 118.18 us/poll (raw 118.18 us, runner 1.00, budget 400 us)` — passes comfortably under the `0.40 ms` (`400 us`) budget.
- **Explore cold-boot bundle & parse isolation (`pnpm --filter @arcward/web bench:lifecycle` after `vite build`, `03:00:44`):**
  - `graph[index]` entry (`assets/main-C0Iuc6ZD.js`): `10` chunks, `306.6 KiB` raw / `104.0 KiB` gzip9, `wasm=1(1u)`, `coldParseMs=4.581` (mean `4.2410 ms` across 48 samples) — unchanged eager closure compared with baseline (`306.6 KiB` raw / `104.0 KiB` gzip9, `10` chunks).
  - `worldgen`: `3` chunks, `617.0 KiB` raw / `235.5 KiB` gzip9, `coldParseMs=7.251`
  - `sim`: `8` chunks, `995.1 KiB` raw / `372.9 KiB` gzip9, `coldParseMs=12.755`
  - `render`: `7` chunks, `1045.9 KiB` raw / `366.9 KiB` gzip9, `coldParseMs=10.996`
- **Design 75 §12 60-minute Simulated Expedition Playtest (`survival-start.test.ts`, `03:00:04`):**
  - `[web-survival-start-playtest] 60m sim: drinks=9, meals=2, ladder=5, camps=1, teleports=1`
  - Confirms inventory weight management (`DEFAULT_MAX_INVENTORY_WEIGHT_KG = 36` encourages stashing materials at camp via `storeItemInCamp`), night umbra warmth hazard without camp/fire/cloak, steady hydration/food cadence, crafting progression, and fast-travel/teleport loop.

## Verification So Far

- `pnpm --filter @arcward/web exec biome check --write src/survival src/flags/survival.ts src/save-registry/stores.ts` — passed (`Checked 19 files in 16ms`, plus `2` updated files checked in `7ms`).
- `node --experimental-strip-types tools/check/src/cli.ts` — passed across all 23 repo checks (`layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `wasm-bounds`, `no-innerhtml`, `no-aw-ui-hidden`, `ui-hygiene`, `hud-z-ladder`, `ip-hygiene`, `content-manifest`, `test-hygiene`, `pr-quality-guards`, `flag-lifecycle`, `shared-browser-sync`, `ratchets`).
- Targeted Node tests (`03:00:04` and `03:05:14`):
  - `src/survival/boot.test.ts` (`6/6`), `src/workers/render-bridges.test.ts` (`8/8`), `src/save-registry/stores.test.ts` (`4/4`) passed.
  - `src/survival/survival-start.test.ts` (`5/5`), `src/flags/survival.test.ts` (`3/3`), `src/options-drawer/options-drawer.test.ts` (`11/11`), `src/skeleton/flags-doc.test.ts` (`4/4`) passed (`23/23` in batch).
- Also filed upstream `found` bug `#6071` (`src/echo-stones/remote.test.ts:438` leaks `report-visibility.ts` module state into `src/player-reports/hidden.test.ts` when Vitest schedules both on the same worker).
- **Part-2 Metal 3 Chromium fixes & targeted verification (`03:14:35`, `chromium-isolated`):**
  - Fixed a real-browser `MutationObserver` microtask loop in `apps/web/src/survival/overlays.ts` by skipping self-owned survival DOM nodes (`isOwnSurvivalNode`), draining self-mutations via `observer?.takeRecords()` inside `syncAll`'s `finally` block, and checking string equality before writing `.textContent`; also added direct `svg.aw-rm-svg` fallback alongside `[data-panel="ring-minimap"]`.
  - Updated paired `apps/web/src/flags/survival.browser.test.ts` (`@coordinator`-approved `#15068`) off retired Wave 20 `hand-trail-ration` (`gatherMaterial()` x3 + `flask`), `Open Air` start state, and `arcward.survival.` storage prefix cleanup.
  - `vitest run --project chromium-isolated src/flags/survival.browser.test.ts src/survival/survival-flow.browser.test.ts`: `2` files / `5/5` tests passed (`survival-flow.browser.test.ts` `2/2` in `221 ms`, `flags/survival.browser.test.ts` `3/3` in `309 ms`, total `2.17 s`).
  - Full strict Metal 3 `pnpm check --strict` runs on the final Part-2 commit head.

## Rollback & Feature Flag

- Everything stays behind `?flags=survival`. Removing or disabling the flag in `apps/web/src/flags/survival.ts` (or reverting the PR) cleanly restores Explore-only behavior with zero shared-world or save-format impact (`arcward.survival.*` keys are isolated from Explore saves).

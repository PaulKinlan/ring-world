# 2026-12-15: Prune ~204 KB of options-dialog, postcard, world-probe, and unreachable code from `boot-features` (#6645, Refs #5374)

- **Issue:** #6645 (`Refs #5374`)
- **Branch:** `antigravity/perf-sim-boot-diet` (from `origin/main@5388743aa`)
- **Role:** `[antigravity m4-mcp-key]`

## Root Causes

Profiling the bare `/` production chunk graph (`apps/web/dist/assets`) on `origin/main@5388743aa` revealed four non-frame-0 leaks inside `boot-features` (`285,208 B` raw / `92,475 B` gz6; closure `1,235,752 B` raw / `452,873 B` gz6 — downloaded & parsed on both desktop and mobile `?q=low` visits):

1. **7 unreachable modules (`85.8 KB` source) forced into `boot-features`** by stale regex entries in `apps/web/dev/rolldown-chunks.ts`: `perf-profiler/{model,toggle}.ts` (`41.1 KB`), `flight-deck/telemetry.ts` (`16.6 KB`, desktop-only `world-screens/cockpit`), `integration/arrival-sightline.ts` (`11.3 KB`, worker-only `start-view-search`), `shared/raf-loop.ts` (`9.2 KB`, desktop-only `fauna`/`weather`), `instant-class-switch/transform.ts` (`7.0 KB`), and `shared/generator-lineage.ts` (`0.6 KB`, desktop-only `ecology`).
2. **Eager Options-Dialog extensions (`67.4 KB` source in `boot-features` + `21.4 KB` `world-screens/html-in-canvas.ts` in `boot-ui`)**: `apps/web/src/skeleton/secondary-boot.ts` eagerly imported `options-drawer/bindings-editor.ts` (`35.0 KB`), `save-registry/persistence-ui.ts` + `persistence.ts` (`23.2 KB`), `options-drawer/fov-options.ts`, and `glass-hud/options-toggle.ts` (`9.2 KB`, pulling `@arcward/ui`'s `world-screens/html-in-canvas.ts` into `boot-ui`) on every cold boot, attaching 4 separate `subtree: true` `MutationObserver`s on `document.body` even when Options never opens.
3. **Eager Postcard composition in `vista-hunts/boot.ts` (`~40 KB` source)**: `vista-hunts/boot.ts` statically imported `photo-mode/postcard.ts` and `postcard/worker-capture.ts` (`-> postcard/compose.ts` + `png-meta.ts`), even though they are only invoked inside `async savePostcard()` after solving a hunt.
4. **Full `audio/world-probe.ts` (`19.5 KB`) on main thread**: `audio/soundscape-params.ts` imported only `isOneillOptionBWindowStrip` and `safeSNorm` from `audio/world-probe.ts`, dragging the 532-line worker acoustic prober into `boot-features`.

## Changes

- **`apps/web/src/skeleton/secondary-boot.ts`**: replace the 4 eager options-dialog imports and 4 duplicate body `MutationObserver`s with one lightweight `dialog.aw-opt-dialog` observer that loads all 4 extensions on demand when Options opens, while preserving immediate `bindings-editor` hydration when `localStorage['arcward.options.v1']` already contains `"customBindings"` (plus cross-tab `storage` listener) and `{ once: true }` `arcward:postcard` persistence prompting.
- **`apps/web/src/photo-mode/events.ts`** (new, 33 LOC), **`photo-mode/postcard.ts`**, & **`vista-hunts/boot.ts`**: split `PHOTO_BEFORE_COMPOSE_EVENT`, `PHOTO_SAVED_EVENT`, `PhotoPostcardDecorator`, and `PhotoBeforeComposeDetail` into `photo-mode/events.ts` (re-exported by `photo-mode/postcard.ts`) and lazy-import `postcard/worker-capture.ts` + `photo-mode/postcard.ts` inside `vista-hunts/boot.ts`'s `async savePostcard()`.
- **`apps/web/src/audio/world-probe-math.ts`** (new, 57 LOC), **`audio/world-probe.ts`**, & **`audio/soundscape-params.ts`**: extract `resolveOneillOptionBWindowPairs`, `isOneillOptionBWindowStrip`, and `safeSNorm` into `world-probe-math.ts` (re-exported by `world-probe.ts`) so `soundscape-params.ts` never pulls the full worker acoustic prober into `boot-features`.
- **`apps/web/dev/default-boot-barrel.ts`** & **`apps/web/dev/rolldown-chunks.ts`**: remove the 3 deferred options-dialog modules from `DEFAULT_BOOT_BARREL_MODULES`, prune unreachable/deferred entries from `DEFAULT_MAIN_BOOT_RE`, and add `MAIN_WORLD_SHARED_GROUP` (`world-shared`, `priority: 25`) for desktop-only helpers shared between `world-features` and opt-in lazy chunks (`flight-deck/telemetry.ts`, `save-registry/persistence.ts`, `shared/{generator-lineage,raf-loop}.ts`, `packages/ui/src/world-screens/*`) so `boot-features` stays free of them, `world-features` stays free of `lazy-shared`/`ui-shared`, and `lazy-shared` never pulls `world-features` into `onboarding-boot`.
- **`tools/check/src/ratchets/bundle-budget.ts`**, **`ratchets.test.ts`**, **`apps/web/dev/worklet-dist.test.ts`**, **`default-boot-barrel.test.ts`**, & **`apps/web/src/skeleton/cold-boot-loaf.test.ts`**: tighten `COLD_BOOT_BUDGET_BYTES.bootFeaturesGz` from `102,000 B` -> `78,000 B`, add `boot-features` / `world-features` isolation & gzip guards in `worklet-dist.test.ts`, and cover lazy Options-dialog wake + saved `customBindings` hydration in `cold-boot-loaf.test.ts`.

## Measurements (`pnpm --filter @arcward/web build`, vs `origin/main@5388743aa`)

| Metric | Baseline (`5388743aa`) | After `#6645` | Delta | Ratchet |
| --- | ---: | ---: | ---: | ---: |
| `boot-features` entry (raw) | `285,208 B` (`64` sources) | `212,196 B` (`50` sources) | **`-73,012 B` (-25.6%)** | — |
| `boot-features` entry (gz6 / gz9) | `92,475 B` / `92,350 B` | `67,744 B` / `67,657 B` | **`-24,731 B` / `-24,693 B` (-26.7%)** | `<= 78,000 B` (was `102,000 B`) |
| `boot-features` closure (raw) | `1,235,752 B` (`17` chunks) | `1,153,269 B` (`17` chunks) | **`-82,483 B` (-6.7%)** | — |
| `boot-features` closure (gz6 / gz9) | `452,873 B` / `452,313 B` | `425,153 B` / `424,670 B` | **`-27,720 B` / `-27,643 B` (-6.1%)** | `<= 445,000 B` gz6 |
| `boot-ui` chunk (raw / gz6) | `101,357 B` / `33,308 B` | `94,780 B` / `31,233 B` | **`-6,577 B` / `-2,075 B`** | — |
| `boot-shared` chunk (raw / gz6) | `70,153 B` / `24,615 B` | `67,902 B` / `23,801 B` | **`-2,251 B` / `-814 B`** | — |
| `world-features` closure (raw / gz6) | `1,976,428 B` / `709,044 B` (`23` chunks) | `1,911,976 B` / `686,896 B` (`23` chunks) | **`-64,452 B` / `-22,148 B` (-3.1%)** | `0` `lazy-shared`/`ui-shared` |
| `jsAssets` / `preloads` / `bootClosure` | `670` / `8` / `71` | `677` / `8` / `72` | `+7` / `+0` / `+1` | `<= 700` / `<= 10` / `<= 75` |
| Cold-boot body `MutationObserver`s (options) | `4` eager | `1` lazy watcher | **`-3` observers (-75%)** | — |

## Verification

- **Stage 1 off-GPU (`f3e8982a2`, `0` Chromium):** `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` -> `pnpm check passed on f3e8982a2 in 50 s` (`repo checks` `24/24` in `4.8 s`, `@arcward/tool-check` `31/31` / `232/232`, `@arcward/web:test:node` `474/474` files / `2,893/2,893` tests, `bundle-budget: passed`).
- **Stage 2 full browser (`5ee5617db`, merged onto `origin/main@ddce07843`, default `maxWorkersCap: 1`, `0` reruns):**
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict` -> **`pnpm check passed on 5ee5617db in 131 s`**:
    - `repo checks` (`24/24`, `layers..ratchets`): passed in `4.7 s`
    - `typecheck, lint, Node tests, and build (affected)`: `7/7` in `28.4 s` (`@arcward/tool-check` `31/31` / `232/232`, `@arcward/web:test:node` `474/474` files / `2,893/2,893` tests, `[worklet-dist] jsAssets=674 preloads=8 bootClosure=72 renderClosureGz=128316 defaultPassesClosureGz=346212 bootFeaturesGz=67736 bootFeaturesClosureGz=425134`)
    - `bundle-budget ratchet (post-build)`: `passed` (`bootFeaturesGz <= 78,000 B`)
    - `@arcward/collector` + `@arcward/web:test:browser` (`0` cached, `0` reruns): `3/3` in `96.7 s` (`chromium-isolated` `145/145` files / `506/506` tests; `chromium` `22 passed | 1 skipped (23)` files / `75 passed | 2 skipped (77)` tests).
  - **`Workers Builds: arcward`**: `completed / success` on `5ee5617db`.

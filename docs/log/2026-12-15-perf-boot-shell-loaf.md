# 2026-12-15 — Cold-Boot `boot-shell` LoAF & Forced-Style Elimination (#6695)

- **Issue:** #6695 (`Refs #5374`)
- **Follow-up (out-of-`owns`):** #6699 (`apps/web/src/gpu-help/panel.ts:360`, `apps/web/src/app.ts:529`, `apps/web/dev/default-boot-barrel.ts:28,31,36`)
- **Branch:** `antigravity/perf-boot-shell-loaf`
- **Owner:** `antigravity m4-bundle`
- **Scope:** `apps/web/src/skeleton/**`, `apps/web/src/main.ts`, `apps/web/dev/rolldown-chunks.ts`, `docs/log/2026-12-15-perf-boot-shell-loaf.md`

## Live-Production Baseline (`2593323d3e72`, `https://arcward.app/admin/api`)

- `753 ms` LoAF (`blockingMs=140 ms`): `boot-shell` `import.then` **`189 ms`** + `Scheduler.yield.then` `42 ms`
- `423 ms` LoAF (`blockingMs=115 ms`): `boot-shell` `Scheduler.yield.then` **`153 ms`** + `35 ms` + `21 ms`
- `221 ms` LoAF (`blockingMs=58 ms`): `boot-shell` `Scheduler.yield.then` **`93 ms`**
- `204 ms` LoAF: `boot-shell` `import.then` `40 ms` (`forcedStyleDuration = 24 ms`) + `Scheduler.yield.then` `8 ms` (`forcedStyleDuration = 6 ms`) = **`30 ms` forced synchronous layout**
- `104 ms` LoAF (`blockingMs=54 ms`): `boot-shell` `Scheduler.yield.then` **`103 ms`**
- Session `38c36010-d473-4e1e-a0df-76f0bf1c4b29` (`no-adapter` `render.fatal` at `+1878 ms`):
  - `web.fauna.start` ran `sim.fauna.init` on `[main]` at `+1386 ms` (`153 ms` LoAF) before any frame painted
  - `underground_caves.render_bridge` ran at `+1859 ms`, then kept polling `underground_caves.context` at `+2865 ms` and `+3564 ms` after `render.fatal`
  - `contextual_hud.attached` ran at `+1970 ms` (`+92 ms` after `render.fatal`) and `onboarding.first_light.start` ran at `+2816 ms` (`+938 ms` after `render.fatal`)

## Forensic Root Causes & Changes Implemented

### 1. Severed Cold-Boot Chunk-Graph Leaks (`apps/web/dev/rolldown-chunks.ts`)
- **`onboarding-boot` (`2.52 MB` -> `607 KB` total / `413 KB` over `boot-shell`):** moved zero-dep helpers (`perf-profiler/{model,toggle}.ts`, `oneill-cylinder/registry.ts`, `skeleton/spa-ring-nav.ts`, `gpu-help/text.ts`) into `boot-shared` and moved 8 onboarding trigger/formatter UI helpers (`atlas/helpers`, `compass/format`, `help/{guards,trigger-style}`, `mode/format`, `ring-picker/{tour,trigger-style}`, `share/trigger-style`) into `boot-ui`. Removed `spa-ring-nav.ts` and `gpu-help/text.ts` from `DEFAULT_MAIN_BOOT_RE` (`boot-features`).
- **`boot-shared` worldgen isolation (`boot-deferred`, `default-flags-lazy`, `gpu-help/panel`):** moved worldgen/noise-backed helpers (`shared-ring-context.ts`, `worldgen-notable-features/layout.ts`, `transit/{flavor,relay-bridge,station-name}.ts`, `packages/noise/src/`) out of `boot-shared` into `boot-worldgen`.
- Added `skeleton/boot-gate.ts` to `MAIN_BOOT_SHELL_RE` (`boot-shell`).

### 2. Eliminated Mid-Frame Stacking & `setTimeout` Preemption (`frame-yield.ts`, `secondary-boot.ts`, `worldgen-pool-spawn.ts`, `main.ts`)
- `apps/web/src/skeleton/frame-yield.ts`:
  - Raised `yieldAnimationFrame()` stalled-`rAF` safety cap from `32 ms` to `YIELD_ANIMATION_FRAME_FALLBACK_MS = 250` ms so slow cold-boot frames (`> 32 ms`) never cancel `rAF` and preempt into mid-frame `setTimeout` callbacks (hidden tabs and Node still fast-path immediately).
  - Removed the `>= 16 ms` wall-clock budget reset (`resetFrameBudgetIfElapsed`) in `createBudgetedYieldQueue` when a separate `frameYieldFn` is configured, ensuring cumulative work resets only across actual `frameYieldFn` paint boundaries instead of stacking mid-frame during cold-boot stalls.
  - Preserved `#6281`'s `mountLazyFlag` `priority: 'high'` contract while keeping `yieldBeforeMount` explicit override and `scheduler.yield()` for normal mounts.
- `apps/web/src/skeleton/secondary-boot.ts`: passed `yieldBeforeJob: true` to `enqueue(...)` for secondary attachments, `bare-launchers`, and `craft-models`.
- `apps/web/src/skeleton/worldgen-pool-spawn.ts`: lowered `SECONDARY_WORLDGEN_SPAWN_BATCH` from `2` to `1` worker per `yieldToMain()` slice.
- `apps/web/src/main.ts`: deferred `scheduleBootHousekeeping()` via `yieldAnimationFrame()` instead of immediate `yieldToMain()`.

### 3. Render-Lifecycle & First-Paint Gating (`apps/web/src/skeleton/boot-gate.ts`, `apps/web/src/skeleton/wire.ts`)
- Added `apps/web/src/skeleton/boot-gate.ts`:
  - `partitionBootFlags()`: splits flags into `fatalSafe` (`compat-request`, `crash-replay`), `corePrePaint` (onboarding chrome, mobile shell/controls/quality, routing), and `postPaintWorld` (`fauna`, `underground-caves`, `first-light`, `contextual-hud`, `world-screens`, `ecology`, `weather`, `audio-*`, etc.).
  - `createRenderLifecycleGate()`: listens on `app.render.on('fatal', ...)` alongside `app.firstFrame` and skeleton shutdown, immediately tearing down `worldStops` on `render.fatal` and clearing the `NO_FRAME_MS` warning timer while leaving `compat-request` + `crash-replay` alive.
  - `applyBootFlagPhases()`: on real default-worker boots (`opts.workers === undefined && flags === undefined`), applies `fatalSafe` + `corePrePaint` (`sliceBudgetMs: 4`), defers `postPaintWorld` and `scheduleSecondaryBootAttachments` strictly behind `app.firstFrame` (`1` flag per animation frame), and skips them completely if `render.fatal` fires first. Fake-worker / explicit-flag tests preserve immediate `applied` semantics while still respecting `render.fatal` short-circuiting and teardown.
- `apps/web/src/skeleton/wire.ts`: deferred `resolveActiveLazyFlags(on)` via `yieldToMain()`, wired `createRenderLifecycleGate` + `applyBootFlagPhases` + `attachSkeletonStatusMessages`, and passed `yieldBeforeJob: true` in `attachOption` (`life-density`).

## Measured Chunk Closures & Budgets (`pnpm --filter @arcward/web build`)

| Target | Before (total closure raw) | After (total closure raw / gz) | Incremental over `boot-shell` (raw / gz) | Heavy-chunk leaks (`lazy-shared` / `ui-shared` / `sim-shared` / `boot-features` / `boot-worldgen` / `layers`) |
| --- | ---: | ---: | ---: | --- |
| `onboarding-boot` | `2,515.4 KB` | `607.2 KB` / `202.9 KB gz` (**-75.9%**) | `412.6 KB` / `132.7 KB gz` | **0** (was 8 heavy chunks) |
| `boot-deferred` | `735.0 KB` (`547.6 KB` over `boot-shell`) | `285.0 KB` / `102.3 KB gz` | `90.4 KB` / `32.1 KB gz` (**-83.5%**) | **0** (was `boot-worldgen` + `layers` + `detmath-seed`) |
| `gpu-help/panel` | `1,143.3 KB` (`955.9 KB` over `boot-shell`) | `281.7 KB` / `100.2 KB gz` | `87.1 KB` / `30.0 KB gz` (**-90.9%**) | **0** (was `boot-features` + `boot-worldgen` + `layers`) |
| `default-flags-lazy` | `785.6 KB` (`598.2 KB` over `boot-shell`) | `336.7 KB` / `117.2 KB gz` | `142.1 KB` / `47.0 KB gz` (**-76.2%**) | **0** (was `boot-worldgen` + `layers` + `detmath-seed`) |
| `boot-features` entry | `67.7 KB gz` | `63.5 KB gz` (budget `78,000 B`) | closure `437,354 B gz` (budget `445,000 B`) | `0` forbidden chunks |
| `initialHtmlAndPreloadGz` | `71,789 B gz` | `72,538 B gz` (budget `75,000 B`, `8 <= 10` preloads) | `boot-shell`: `63,490 B gz`, `jsAssets=668 <= 700` | `bootClosure=53 <= 75` |
| `onboarding-boot` entry | `47,026 B gz` | `46,995 B gz` (budget `50,000 B`) | — | — |

## Verification

- Added `apps/web/src/skeleton/boot-gate.test.ts` (8 pure-Node tests covering flag partitioning, pre-firstFrame deferral, early & late `render.fatal` short-circuiting/teardown while preserving `compat-request` + `crash-replay` and clearing `NO_FRAME_MS`, `yieldAnimationFrame` `>= 200 ms` fallback, `createBudgetedYieldQueue` no mid-frame reset, high-priority `mountLazyFlag` yield, 1-by-1 worldgen pool spawn, `main.ts` housekeeping deferral, and real `dist/assets` chunk-closure isolation).
- Stage 1 (off-GPU, `0` Chromium):
  - `apps/web` pure-Node skeleton + `vite.config.test.ts` + `dev/worklet-dist.test.ts`: `24/24` files passed (`[worklet-dist] worklets=35 jsAssets=668 preloads=8 bootClosure=53 renderClosureGz=128810 defaultPassesClosureGz=348071 bootFeaturesGz=63561 bootFeaturesClosureGz=437406`).
  - `@arcward/tool-check`: `31/31` files, `232/232` tests passed (all static ratchets incl. `max-loc`, `dead-code`, `no-model-names`, `ui-hygiene`).
  - Full Stage-1 `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run recorded on Draft PR #6696.
- Stage 2 (browser tests on `[chromium-slot]`, default `maxWorkersCap: 1`, `origin/main@ab23636ea` merged in):
  - Full uncached `env -u CI pnpm check --strict` on `338c610ac`: **`pnpm check passed on 338c610ac in 127 s`** (`repo checks` `24/24` in `4.9 s`, `typecheck, lint, Node tests, and build` in `28.4 s` incl. `@arcward/web:test:node` `476/476` files / `2,909/2,909` tests, post-build `bundle-budget: passed`, full `@arcward/web:test:browser` isolated **`145/145` files / `508/508` tests** + copy fallback **`22 passed | 1 skipped (23)` files / `75 passed | 2 skipped (77)` tests** in `93.6 s`, `0` failures, `0` reruns).
  - `Workers Builds: arcward`: `completed / success` (`id=152961039728` on `338c610ac`; identical non-doc tree).
  - Final docs-only commit re-checked cleanly with `env -u CI pnpm check --strict` and recorded on PR #6696.

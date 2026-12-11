# 2026-12-11 — `web-ring-repairs` (`#4938`)

**Agent:** `[antigravity gemini]` (`render-sky`)
**Task:** `docs/tasks/web-ring-repairs.md` (`#4938` — G5: Find, follow and do repairs; watch the sky change) behind `?flags=ring-repairs`
**Status:** Ready for Review (`@arcward/sim` direct integration complete after `#4936` `PR #5150` and `#4937` `PR #5156` merged to `main`; temporary `sim-mirror.ts` deleted)

## What was built

- `apps/web/src/flags/web-ring-repairs.ts` + updated `README.md` (`pnpm --filter @arcward/web flags:doc`): registers `?flags=ring-repairs` behind dynamic `import('../ring-repairs/boot.ts')` so bare `/` adds `0 B` to the static bundle (`bundle-diet.test.ts` PASS).
- `apps/web/src/ring-repairs/model.ts`:
  - Imports `RingRepairLog`, `DEFAULT_REPAIR_SEQUENCES`, `DEFAULT_REPAIR_SITE_RADIUS_M`, `checkSiteProximity`, and `parseRepairSnapshot` directly from `@arcward/sim` (temporary `sim-mirror.ts` removed).
  - `createRingRepairsController(spec, opts)`: deterministic fault discovery (`describeRingFaults(ringContext(spec))`), pristine-ring guard (`details.length === 0` skips storage read/write and exposes zero faults/pages/prompts), seam-safe distance & work-zone prompts, Scheme C segment index resolution, fault-aware light evaluation (`@arcward/light` `lightAtWithFaultsInto`), and safe `localStorage` persistence (`arcward.ring-repairs.v1:<ringKey>`, registered in `apps/web/src/save-registry/stores.ts`).
  - `computeOverheadArchLook(spec, playerPos, currentLook, fault)`: converts repaired fault span (`startNorm + lengthNorm * 0.5`) to local camera `[yaw, pitch]` aimed skyward toward the overhead axis spine (`0.72 R`), shadow-plate band (`0.76 R`), or corridor span (`0.90 R`), holding `camYaw` smoothly when standing near a fault longitude (`Math.abs(dx) < safeR * 0.025 && dz > 0`) and capping pitch at `Math.min(LOOK_PITCH_LIMIT_RAD - 0.04, 0.95)` rad so the overhead ring arch stays framed.
- `apps/web/src/ring-repairs/ui.ts`:
  - Uses `KeyedFaultList` to update existing `[role="listitem"]` rows in place so `"Waypoint"` and `"Look at arch"` buttons keep keyboard focus across 400ms HUD ticks.
  - Mounts an accessible `"Faults (repaired/total)"` tab and page (`[role="tablist"]`, `aria-controls`, ArrowLeft/Right navigation, progress bars, scale labels, access notes, `"Waypoint"`, and `"Look at arch"` actions) inside `@arcward/ui`'s `.aw-p-atlas .aw-atlas-sheet` whenever the ring has faults, and removes every injected node cleanly when on a **pristine** ring (`#4938` Step 1 requirement).
  - Provides a compact standalone `"Faults"` drawer + site work prompt pill (`[data-action="work"]`) + completion banner when `.aw-p-atlas` is absent (`?flags=ring-repairs`), hidden cleanly on `.aw-clean`, `forced-colors` accessible, zero `innerHTML`, zero `!important`, canonical HUD z-index (`var(--aw-z-hud-pill, 15)`).
- `apps/web/src/ring-repairs/boot.ts`: wires live sim view ticks, ring switching (`onRingChange`), persisted mask restoration, `setArtificialRepairs` (`@arcward/render`), `repairArtificialSegment` (`@arcward/sim`), and `followPath` overhead arch camera nudge (reduced-motion aware) on `repairComplete`.
- Tests (`model.test.ts` + `ring-repairs.browser.test.ts`): Step 1 pristine-ring absence tests, wrap-safe proximity & cooldown enforcement, Scheme C sky mask & light recovery verification, corrupt/prototype-polluted storage safety, Atlas DOM tab integration, button focus preservation across ticks, and Clean View / `stop()` teardown.

## Checks & measurements

- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS (`0` errors)
- `pnpm exec biome check apps/web/src/ring-repairs apps/web/src/flags/web-ring-repairs.ts apps/web/src/save-registry/stores.ts`: PASS (`7` files clean)
- Repeated Node Vitest (`--repeats 3`): `4` files / `18` tests PASS (`bundle-diet.test.ts`, `flags-doc.test.ts`, `model.test.ts`, `stores.test.ts`)
- Repeated Chromium Vitest (`--project chromium-isolated --repeats 3`): `src/ring-repairs/ring-repairs.browser.test.ts` (`3/3` PASS)
- Live Chromium Apple Metal-3 visual verification (`wind-ward`, `?flags=ring-repairs`, `class=bishop&light=artificial`, fault `ls-10` at `t=0.938`, `errors: []`):
  - Before (`docs/log/2026-12-11-feat-4938-web-ring-repairs/sky-before-repair.png`): site prompt shows `8/12 work -> Rebalance rail` with unlit/faulted overhead segment.
  - After (`docs/log/2026-12-11-feat-4938-web-ring-repairs/sky-after-repair.png`): shows completion banner (`"Repaired Sky Segment #11 — sky arch segment illuminated overhead"`), camera tilted skyward with illuminated sky arch segment overhead.
- Full workspace `pnpm check` run on final clean commit recorded on `PR #5159`.

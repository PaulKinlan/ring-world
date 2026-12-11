# 2026-12-11 — `web-ring-repairs` (`#4938`)

**Agent:** `[antigravity gemini]` (`render-sky`)
**Task:** `docs/tasks/web-ring-repairs.md` (`#4938` — G5: Find, follow and do repairs; watch the sky change) behind `?flags=ring-repairs`
**Status:** Draft PR (stacked on `PR #5150` `#4936` `sim-ring-repairs` via clean local mirror `apps/web/src/ring-repairs/sim-mirror.ts`, per `AGENTS.md`)

## What was built

- `apps/web/src/flags/web-ring-repairs.ts` + updated `README.md` (`pnpm --filter @arcward/web flags:doc`): registers `?flags=ring-repairs` behind dynamic `import('../ring-repairs/boot.ts')` so bare `/` adds `0 B` to the static bundle (`bundle-diet.test.ts` PASS).
- `apps/web/src/ring-repairs/sim-mirror.ts`: temporary local structural mirror matching `PR #5150` (`#4936`) `RingRepairLog`, `DEFAULT_REPAIR_SEQUENCES`, `DEFAULT_REPAIR_SITE_RADIUS_M`, `checkSiteProximity`, and `parseRepairSnapshot`. Ready to delete and swap directly to `@arcward/sim` imports once `PR #5150` merges.
- `apps/web/src/ring-repairs/model.ts`:
  - `createRingRepairsController(spec, opts)`: deterministic fault discovery (`describeRingFaults(ringContext(spec))`), pristine-ring guard (`details.length === 0` skips storage read/write and exposes zero faults/pages/prompts), seam-safe distance & work-zone prompts, Scheme C segment index resolution, fault-aware light evaluation (`@arcward/light` `lightAtWithFaultsInto`), and safe `localStorage` persistence (`arcward.ring-repairs.v1:<ringKey>`, registered in `apps/web/src/save-registry/stores.ts`).
  - `computeOverheadArchLook(spec, playerPos, currentLook, fault)`: converts repaired fault span (`startNorm + lengthNorm * 0.5`) to local camera `[yaw, pitch]` aimed skyward toward the overhead axis spine (`0.72 R`), shadow-plate band (`0.76 R`), or corridor span (`0.90 R`).
- `apps/web/src/ring-repairs/ui.ts`:
  - Mounts an accessible `"Faults (repaired/total)"` tab and page (`[role="tablist"]`, `aria-controls`, ArrowLeft/Right navigation, progress bars, scale labels, access notes, `"Waypoint"`, and `"Look at arch"` actions) inside `@arcward/ui`'s `.aw-p-atlas .aw-atlas-sheet` whenever the ring has faults, and removes every injected node cleanly when on a **pristine** ring (`#4938` Step 1 requirement).
  - Provides a compact standalone `"Faults"` drawer + site work prompt pill (`[data-action="work"]`) + completion banner when `.aw-p-atlas` is absent (`?flags=ring-repairs`), hidden cleanly on `.aw-clean`, `forced-colors` accessible, zero `innerHTML`, zero `!important`, canonical HUD z-index (`var(--aw-z-hud-pill, 15)`).
- `apps/web/src/ring-repairs/boot.ts`: wires live sim view ticks, ring switching (`onRingChange`), persisted mask restoration, `setArtificialRepairs` (`@arcward/render`), `repairArtificialSegment` (`@arcward/sim`), and `followPath` overhead arch camera nudge (reduced-motion aware) on `repairComplete`.
- Tests (`model.test.ts` + `ring-repairs.browser.test.ts`): Step 1 pristine-ring absence tests, wrap-safe proximity & cooldown enforcement, Scheme C sky mask & light recovery verification, corrupt/prototype-polluted storage safety, Atlas DOM tab integration, and Clean View / `stop()` teardown.

## Checks & measurements

- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS (`0` errors)
- `pnpm exec biome check apps/web/src/ring-repairs apps/web/src/flags/web-ring-repairs.ts apps/web/src/save-registry/stores.ts`: PASS (`8` files clean)
- Repeated Node Vitest (`--repeats 3`): `5` files / `27` tests PASS (`flags.test.ts`, `model.test.ts`, `flags-doc.test.ts`, `bundle-diet.test.ts`, `stores.test.ts`, `bare-launchers.test.ts`).
- `pnpm check --browser=none`: pending completion in current session.

## Pending before Ready / Merge

1. Land `PR #5150` (`#4936` `sim-ring-repairs`), merge `origin/main`, delete `sim-mirror.ts`, and swap imports to `@arcward/sim`.
2. During `[chromium-slot]` + `[gpu-lock]` turn: run real Chromium `ring-repairs.browser.test.ts` + full uncached `pnpm check`, and capture before/after overhead sky arch screenshots on a faulted artificial ring under `?flags=ring-repairs`.

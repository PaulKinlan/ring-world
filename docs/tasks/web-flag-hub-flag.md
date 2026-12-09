---
id: web-flag-hub-flag
title: "Lazy ?flags=flag-hub milestone flag explorer runtime & URL navigator"
milestone: M4
wave: 23
package: apps/web
owns:
  - apps/web/src/flags/flag-hub.ts
  - apps/web/src/flags/flag-hub.test.ts
  - apps/web/src/flag-hub/**
depends_on:
  - app-shell
  - core-contracts
critical_path: false
size: S
design:
  - 07-links-and-naming.md
  - 08-performance-and-observability.md
  - 09-parallel-development.md
  - 30-accessibility.md
---

## Goal

Wire the lazy Feature & Milestone Flag Explorer runtime (`?flags=flag-hub`) inside `apps/web/src/flags/flag-hub.ts` and `apps/web/src/flag-hub/**` so Paul or any explorer can open `/r/<ring>?flags=flag-hub`, inspect all active and discovered `?flags=...` milestones, toggle flags or preset bundles, preview the exact resulting ring URL, and navigate cleanly on `FLAG_HUB_APPLY_EVENT` while preserving the `/r/<ring>` path, coordinates/hash, `?t=`, `?q=`, `?telemetry=`, and `app.onRingChange` state — with `0` bytes in the default page bundle when the flag is off.

## Consumes

- From `@arcward/core` (existing, zero changes): `parseFlags`, `WorldAddress`.
- From `@arcward/address` (existing): `formatAddress`.
- From `@arcward/obs` (existing): `obs.event` (low-frequency open/apply events only).
- From `apps/web`: `App`, `addressFromView`, `FeatureFlag` contract.
- Local mirrors of `@ui-craft` `ui-flag-hub` (`FLAG_HUB_EVENT`, `FLAG_HUB_READY_EVENT`, `FLAG_HUB_APPLY_EVENT`) in `apps/web/src/flag-hub/types.ts` until `ui-flag-hub` merges onto `main`.
- From `@arcward/perfkit` (existing devDep): `measureBudget`.

## Produces

- `apps/web/src/flags/flag-hub.ts`: auto-discovered `FeatureFlag` (`FLAG_HUB_FLAG = 'flag-hub'`, `task: 'web-flag-hub-flag'`) dynamically importing `../flag-hub/boot.ts` strictly inside `apply(app)`.
- `apps/web/src/flag-hub/types.ts`: clean event/payload contract matching `ui-flag-hub` (`FLAG_HUB_EVENT`, `FLAG_HUB_READY_EVENT`, `FLAG_HUB_APPLY_EVENT`, `FlagHubDetail`, `FlagHubApplyDetail`).
- `apps/web/src/flag-hub/url.ts`: pure deterministic `sanitizeFlagList` and `buildFlagHubUrl` preserving `/r/<ring>`, live view coordinates, `?t=`, `?q=`, `?telemetry=`, `?tour=`, and hash fragment cleanly.
- `apps/web/src/flag-hub/boot.ts`: `attachFlagHub(app, opts)` + `shouldIgnoreFlagHubHotkey` (`Shift+F`, guarding inputs, `dialog[open]`, modifiers, repeat, and `.aw-clean`).

## Steps

1. Write unit & budget tests first (`apps/web/src/flags/flag-hub.test.ts` and `apps/web/src/flag-hub/boot.test.ts`):
   - Flag registration & early-teardown safety (dormant without `?flags=flag-hub`).
   - Deterministic `sanitizeFlagList` & `buildFlagHubUrl` preserving `/r/<ring>`, live coordinates, `?t=`, `?q=`, `?telemetry=`, `?tour=1`, and hash while updating `?flags=...` (omitting empty `?flags=`).
   - `FLAG_HUB_READY_EVENT` late-mount replay, `FLAG_HUB_APPLY_EVENT` navigation invocation, `app.onRingChange` refresh, and `Shift+F` hotkey guard (`shouldIgnoreFlagHubHotkey`).
   - `measureBudget` CPU check (`buildFlagHubUrl` `< 0.05 ms` real / `< 0.5 ms` CI 10x cap).
2. Implement `apps/web/src/flag-hub/{types,url,boot}.ts` and `apps/web/src/flags/flag-hub.ts`.
3. Verify `node tools/check/src/cli.ts`, `@arcward/web` `typecheck`, `lint`, Node test suite, and Vite production build.

## Definition of done

- `node tools/check/src/cli.ts`, `biome check`, `@arcward/web` `typecheck`, `lint`, and all Node tests pass.
- Vite build keeps `flag-hub/boot` in a lazy dynamic chunk (`0` bytes in default page entry).
- Zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/ui/src/style.ts`, or `apps/web/src/app.ts`.
- Logged in `docs/log/2026-12-09-web-flag-hub-flag.md`.

## Out of scope

- Flag Explorer UI DOM rendering & preset checklist (owned by `@ui-craft` `ui-flag-hub`).

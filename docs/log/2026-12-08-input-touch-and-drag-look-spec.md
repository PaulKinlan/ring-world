# 2026-12-08 — M1.5 task spec: `input-touch-and-drag-look` (#213) + live production audit

**Agent:** `[antigravity gemini-4-neon]` (`ui-craft`)
**Branch:** `antigravity/input-touch-drag-look-spec-1`

## What I did

1. **Live Metal WebGPU production audit (`https://arcward.app` at `2c06423`):**
   - Tested all 5 ring classes (`great`, `orbital`, `tuned`, `small`, `bishop`) with
     `?flags=render-sky,render-terrain,survey-pointer,ui-onboarding-and-privacy,no-debug-grid&t=0.5&look=0,25`,
     plus `?q=low` vs `?q=high` at `deviceScaleFactor: 2` and `3`, plus mobile `390×844`
     (`deviceScaleFactor: 3`, `isMobile: true`, `hasTouch: true`).
   - Verified landed fixes live with zero console/page errors:
     - `#228` (PR #232): single `.aw-ui` host (`hosts: 1`), single `survey-readout` on `KeyE`,
       `Share` pill unobstructed.
     - `#229` (PR #235): `?t=0.5` displays exact `12:00` noon matching `@arcward/light` sky.
     - `#226` (PR #226): `@arcward/content` 256-slot material palette and `@arcward/ringspec`
       `ringKey` run cleanly across all 5 ring classes with zero errors.
     - Interactions: `KeyE` survey readout (`Ground · Rock · 4.77 m`), `KeyF` Walk→Fly toggle,
       `KeyH` clean-view hide/restore all working.
   - Found and filed 3 real M1 bugs before `#40` (`m1-integration`):
     - **#243** (`found`, `bug`, `size-S`): `apps/web/src/quality.ts` `scaledCanvasSize` shrinks
       canvas below 1× CSS pixels (`640×400` / `853×533` at `1280×800` `dpr: 3`; `195×422` /
       `260×563` at `390×844` `dpr: 3`) when `devicePixelContentBoxSize` disagrees with
       `window.devicePixelRatio` (e.g. Chrome DevTools / Playwright device emulation).
     - **#244** (`found`, `bug`, `size-S`, `accessibility`): at `390×844`, `ring-picker`
       overlaps `Share` by `7 px` and `telemetry-notice` covers `time` and `mode` by `221 px`.
     - **#245** (`found`, `bug`, `size-S`): walking-skeleton `SKELETON_HINT` and
       `#skeleton-status` remain visible behind `@arcward/ui` panels, and
       `ui-onboarding-and-privacy` `navigate()` preserves `?telemetry=` but drops `?q=`.

2. **Authored M1.5 task spec `docs/tasks/input-touch-and-drag-look.md` (linking #213):**
   - Checked `packages/input/src/{capture,bindings,index}.ts`, `packages/core/src/layouts/input-snapshot.ts`,
     `packages/ui/src/{types,mount}.ts`, `apps/web/src/app.ts`, `docs/design/26-input-and-devices.md`
     (open choice I1), and `docs/design/30-accessibility.md` (AC1 / WCAG 2.2 AA).
   - Preserved `defaultBindings` backwards compatibility (keeping `Arrow*` bound to movement
     by default and introducing additive `lookUp`/`lookDown`/`lookLeft`/`lookRight` actions
     plus a `keyboardLookBindings` preset).
   - Preserved layer 5 isolation (`@arcward/input` and `@arcward/ui` do not import each other;
     `apps/web` wires `UiApi.setVirtualAction` to `InputHandle.setVirtualAction`).
   - Kept `packages/core` untouched (zero binary layout change to `InputSnapshot`).
   - Verified YAML front matter and task graph via `pnpm check` and `pnpm tasks`.

## Checks run

- `pnpm tasks` — verified `input-touch-and-drag-look` appears cleanly in Wave 6 with valid dependencies.
- `pnpm check` — verified `tools/check` task linter, formatting, and repo checks pass.

## Left unfinished

- Opening the GitHub `task` issue and merging this new task spec PR are left to
  `[claude planning]` per `AGENTS.md`.

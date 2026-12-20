---
id: walking-skeleton
title: "Walking skeleton: the real page, workers and input, deployed"
milestone: M1
wave: 3
package: apps/web
owns:
  - apps/web/src/skeleton/**
  - apps/web/src/flags/walking-skeleton.ts
  - docs/ops/skeleton.md
  - tools/bench/gpu-checks/walking-skeleton.ts
depends_on: [app-shell, render-core, sim-core, input, deploy-pipeline]
critical_path: true
size: S
design: [05-architecture.md, 14-threads-and-workers.md]
---

## Goal

The thinnest version of the whole game running for real, on Cloudflare, as early as
possible: the real page starts the real sim and render workers over the real
transport, input reaches sim through the shared snapshot, sim's view reaches render,
and the debug grid moves when you move the mouse and press the keys. From here on
every task switches its work on in this page behind a flag, so parts meet each other
weeks before integration (decision `2026-12-08-rr5-early-skeleton-and-deploy`). It
opens as soon as its dependencies merge; it is the first task of wave 3 only because
of the dependency rule.

## Consumes

`startApp` and the worker entries from `app-shell`; the frame loop and debug grid
pass from `render-core`; the fixed-step loop and fly camera from `sim-core`;
`startInput` from `input`; the snapshot layouts and messages from `core`; the preview
deploys from `deploy-pipeline`.

## Produces

- `apps/web/src/skeleton/wire.ts`: the one place that connects the real parts with no
  stand-ins (page, both workers, snapshots or their copy fallback, the obs hub).
- `apps/web/src/flags/`: one file per feature flag, `<task-id>.ts`, exporting
  `{ name, task, turnsOn, apply(app) }`, found by `import.meta.glob` (no list to
  edit, 09). This task adds the folder, the loader (`skeleton/flags.ts`) and a first
  flag for the copy fallback. Each later task adds only its own file, and
  `m1-integration` deletes them one at a time.
- `apps/web/src/skeleton/skeleton-{copy,defaults,shared}.browser.test.ts` (split from
  `skeleton.browser.test.ts` by #4616): start the page headless, send
  key and pointer events, and check that the view snapshot's position and look
  change and that a frame is presented.
- `docs/ops/skeleton.md`: how a task switches itself on behind `?flags=<name>` and
  how to check it on its preview URL.

## Steps

1. The browser test first (it fails until the wiring exists).
2. Wire the parts; fix what does not fit by small PRs to the owning packages, or a
   `contract` PR if a shared type is wrong. List every mismatch found in the log:
   finding them is the point of this task.
3. Open the preview URL from the pull request and check the list below.

## Definition of done

On the Cloudflare preview: `crossOriginIsolated === true`; both workers start; the
grid moves under keyboard, mouse and gamepad; with shared memory turned off by flag,
the copy fallback gives the same result; frame, sim and input spans arrive in the
preview database; the browser test passes in CI.

## Needs a real GPU

Run by `pnpm bench --gpu-check walking-skeleton` on Paul's computer once
`bench-harness` has it: frame time of the empty scene, and that the WebGPU adapter is
the real one.

## Out of scope

Sky, terrain, rings, UI beyond what `app-shell` already shows.

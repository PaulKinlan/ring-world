# 2026-12-20 web-compat-level-offer (#7360)

Claude Code [claude compat-level], thread "Build the WebGPU compatibility level". Task
`docs/tasks/web-compat-level-offer.md`, decision `2026-12-20-build-a-compatibility-level`.

## What changed

- `apps/web/src/compat-request/level.ts`: the page flag `compat-level` offers the level; the
  render flag `compat-level-render` (render's `COMPAT_LEVEL_FLAG`, renamed from
  `compat-level` in #7359 so the two do not collide) starts the renderer at it.
  `compatLevelUrl` adds the render flag to the address, keeping path, other params and hash.
- `compat-request/watch.ts`: with the offer on, a compatibility-only probe result after a
  `no-adapter` / `device-create` failure reloads the page once with `compat-level-render`
  (in place of the "not yet" line). A page that already carries the render flag never
  reloads; if it failed again the panel says "Your machine can run a simpler kind of
  WebGPU, but the simpler picture did not start either." With the flag off the panel says
  what it said before. The watcher already runs after a render failure (`compat-request` is
  fatal-safe in `skeleton/boot-gate.ts`), so boot-gate is unchanged.
- `compat-request/level-note.ts`: on a page at the level, after the first frame, event
  `web.gpu.compat_level` `{ ms }` and a closable note: "Simpler picture: this browser offers
  only a basic kind of WebGPU here, so some effects are off. Why?" linking to
  `/help/webgpu.html`.
- `flags/web-compat-level-offer.ts` registers `compat-level` (off by default).
- `compat-level-render` is listed as not a setting in
  `flag-hub/flag-registry-single-source.test.ts` (done in #7359, PR 7439).

No browser storage is used: the address is the loop guard.

## Tests

- `compat-request/level.test.ts` (Node, 8), with fake adapters: flag off keeps today's line;
  a core adapter never takes the path; flag on restarts exactly once and adds no line;
  already at the level gives the honest line, no second restart; address helpers.
- `compat-request/level-note.browser.test.ts` (3): same help page as the panel; event and
  closable note after the first frame; nothing when stopped first.

## Tried in the container (headless Chromium 158, 640 x 360, `pnpm dev`)

- Restart path: no GPU flags (the render worker finds no adapter) and the page's
  `navigator.gpu` faked to return a compatibility-only adapter for the probe
  (`/mnt/project-files/compat-level/offer.cjs`). `/r/amber-hollow?q=low&flags=compat-level`
  reloaded once to `...flags=compat-level,compat-level-render`, failed again (no adapter in
  the worker, as expected) and showed the honest line. No loop.
  Screenshot `compat-level-restart-failed-panel.png`.
- Core machine: Vulkan, `?flags=compat-level`: no reload, no note, no panel.
- At the level: Vulkan, `?flags=compat-level,compat-level-render`: the game drew and the
  note showed. Screenshot `compat-level-note-640x360.png` (project files `compat-level/`).
  At 640 x 360 the note overlaps the first-visit telemetry notice until that is closed.

The container has no adapter that is compatibility-only for the worker while core fails, so
the full rescue (core fails, level draws) is not shown end to end here: the two halves are.

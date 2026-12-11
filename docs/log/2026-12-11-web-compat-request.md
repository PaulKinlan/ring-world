# 2026-12-11 web-compat-request (#4918)

Claude Code (Fable 5.2). Task `docs/tasks/web-compat-request.md`, idea W10 "Reach more
machines", design `docs/design/50-reach-more-machines.md`. Pull request 5011.

## What was built

- `apps/web/src/compat-request/probe.ts`: `probeCompatibility()` asks the browser for an
  adapter with `featureLevel: 'compatibility'` and returns
  `{ found, compatOnly, core, info, limits }`. It never throws. `info` is the adapter's
  vendor, architecture, device and description (120 characters each at most); `limits` is
  the adapter's value for 17 limits, the ones compatibility mode lowers and the ones the
  renderer leans on.
- `apps/web/src/compat-request/watch.ts`: `watchCompat()` waits for the render worker's
  `fatal` message. Only when its reason is "no adapter" or "no device" (the same sorting
  the help panel uses, `classifyRenderFatal`) does it run the probe, once per page. Then:
  - event `web.gpu.compat`, always: `{ reason, category, found, compatOnly, core }` and,
    when an adapter was found, its description fields and its limits as JSON;
  - counter `web.gpu.compat_only`, +1 when the adapter exists and cannot do full WebGPU;
  - in that same case, one more line on the troubleshooting panel, under its first
    paragraph: "Your machine can run a simpler kind of WebGPU. We do not support it yet."
- `apps/web/src/flags/compat-request.ts`: switches it on with `?flags=compat-request`.
  Off by default. On a machine where the renderer starts it does nothing: it listens for
  one message and stops watching the page at the first frame.
- No `packages/core` change, no browser storage (nothing for `SAVE_SPECS`), nothing drawn.

## What "compatibility only" means here

Chrome answers a compatibility request with a full-WebGPU adapter whenever the hardware
can do full WebGPU (Chrome 146 notes,
https://developer.chrome.com/blog/new-in-webgpu-146). Such an adapter carries the feature
`core-features-and-limits`. So the machines a compatibility level would rescue are the
ones where the adapter exists and that feature is missing: `compatOnly`. The case
"adapter found and it is a full one" (`core: true`) is recorded too, because it means the
first failure was something else (for example a worker-only or power-preference problem),
which is worth knowing but is not a rescue.

Share of failures that could be rescued: `web.gpu.compat` events with `compatOnly: true`
over `render.fatal` events whose category is `no-adapter` or `device-create`
(`pnpm -s logs events --remote --name 'web.gpu.compat' --since 7d --json`).

## Two departures from the task file

- The task says "the adapter description on the existing failure event". The existing
  event (`render.fatal`) is sent from `apps/web/src/app.ts`, which this task does not own,
  and it is sent before the probe can have answered. The description goes on a companion
  event, `web.gpu.compat`, in the same session, which also repeats the reason and
  category so one event is enough to query.
- The help panel (`apps/web/src/gpu-help`) is not edited either. The line is added to the
  panel's element from outside, after it appears. Flags apply after boot, so the failure
  can be reported before this code listens; the panel on the page is then the record of
  the failure, and the probe runs when the panel appears.

## Checked

- Tests first (17, Node, fake adapters): a working renderer never triggers the probe;
  failures that are not about the adapter never trigger it; a failed probe and a probe
  that throws change nothing on screen and count nothing; one probe however many failures
  arrive; the line is re-added when the panel is replaced; started after the failure;
  stop. Watched them fail (modules missing) before writing the code.
- Which adapters Chromium 158 in this container gives (headless, 2026-12-11):
  - no flags: no adapter for either request (this is the "failed probe" case, for real);
  - `--enable-unsafe-webgpu --use-webgpu-adapter=opengles --use-angle=swiftshader`: the
    normal request gives a full SwiftShader adapter, and the compatibility request gives
    an OpenGL ES adapter without `core-features-and-limits` (5 features against 21). So
    `featureLevel: 'compatibility'` and the feature test behave as documented. That
    launch line is also what `render-compat-audit` (#4919) needs.
  - No flag combination here makes the normal request fail while the compatibility one
    works, so that exact machine was reproduced with a stand-in (next point).
- In the real page (`pnpm dev`, `/r/amber-hollow?q=low&flags=compat-request`):
  - no adapter at all: the panel shows with no extra line; the dev collector received
    `web.gpu.compat` `{ found: false, compatOnly: false, core: false }`;
  - the same browser with the main thread's compatibility request answered by a stand-in
    adapter (the render worker's failure is real): the panel shows the new line under its
    first paragraph; the dev collector's `events` table has `web.gpu.compat` with the
    description and limits, and its `counts` table has `web.gpu.compat_only` = 1;
  - without the flag: no line, no event.
- On the preview (`df2b8711-arcward.kinlan-test.workers.dev`, commit 5332a48) with the
  flag and the same stand-in adapter: the panel showed the line, and the page posted
  `web.gpu.compat` and `web.gpu.compat_only` to the collector (answer 204).
  Telemetry is sent in batches; the event arrived about 10 s after the failure.
- `pnpm check` passed on 5332a48 (254 s).

## Left for later

- Default on: the probe only runs after a failure, so the task asks for it to be on by
  default. Asked on the issue; flag defaults were left alone here, as asked.
- A real compatibility-only machine (an older Android phone, or a desktop on OpenGL ES or
  Direct3D 11 only) has not been seen. The first `compatOnly: true` event from production
  is the real test.

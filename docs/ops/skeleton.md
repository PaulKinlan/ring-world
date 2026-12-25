# The walking skeleton: switching your work on behind a flag

Owner: task `walking-skeleton` (issue #90). Decision `2026-12-08-rr5-early-skeleton-and-deploy`:
every task switches its work on in the real, deployed page behind `?flags=<name>`, so the
parts meet each other long before integration. Task `m1-integration` removes the flags one
at a time as the work becomes the default.

## What the page is

`apps/web/src/main.ts` calls `startSkeleton` (`apps/web/src/skeleton/wire.ts`), which:

1. reads `?flags=` and picks the flag files in `apps/web/src/flags/` that match;
2. lets each one change the boot options (`configure`);
3. starts the page with `startApp` (`apps/web/src/app.ts`): obs hub, the real render worker
   (`@arcward/render`), the real sim worker (`@arcward/sim`), the worldgen stand-in until
   `worldgen-terrain` merges, snapshots in shared memory (or copied, see below), and
   `@arcward/input` (keyboard, mouse with pointer lock, gamepad);
4. once the workers have started, calls each flag's `apply(app)`.

Flags that need no page code (render passes that export `flag`) work without a file: every name
in `?flags=` reaches every worker. A name the code reads still has to be registered, as a page flag
file here or as a render pass flag, so the Flag Hub (Shift+F, needs `?flags=flag-hub` or a bare
link) can list it: `apps/web/src/flag-hub/flag-registry-single-source.test.ts` scans
`apps/web/src` and `packages/render/src` for `*_FLAG` constants and `*flags`/`*Flags`
`.includes`/`.has` reads, and fails on any flag name registered in neither place. A name that is
deliberately not a setting (a worker-only sentinel, a developer workbench switch) goes in that
test's `NOT_A_SETTING` table with its reason.

## Adding your flag

Add one file, `apps/web/src/flags/<your-task-id>.ts`. It is found by `import.meta.glob`;
there is no list to edit. Then run `pnpm --filter @arcward/web flags:doc` and commit
`README.md`: its "All feature flags" table is generated from the flag files and render
passes, and a web test fails while it is out of date. `turnsOn` is the description shown
there, so make it one clear sentence. The `hub` field is where the settings UI entry
lives: its label, milestone group, optional description and the flags it implies. The Flag
Hub is built from the flag files, so there is no separate catalogue to edit, and a web test
fails if a `hub` names a milestone that does not exist.

To make a flag on by default, give its file a `defaults` field: `{ group, order }`. The
`group` is one of the `DefaultGroup` names in `skeleton/flags.ts` (`core`, `m15-hifi`,
`living-ring`, `world-objects`, `docked-tools`, `baseline-render`, `scenery`,
`bare-root-lazy`) and decides what switches it off: the umbrella opt-out
(`?flags=no-living-ring`, `no-scenery`), a low-quality start, `no-render-hifi`
(`DEFAULT_GROUP_POLICY` in `skeleton/default-flags.ts`). `order` is its position in the
group's list (unique within a group; a collision throws). `SKELETON_DEFAULT_FLAGS` and the
group constants in `wire.ts` are derived from these fields, so there is no list to edit.
It is not `defaultEnabled`, which makes `flagsOn` run the file's `apply()` without the name
reaching the workers. A default that is only a render pass has no page file to hold the
field: those names are the `RENDER_ONLY_DEFAULTS` in `skeleton/default-flags.ts` and, for
scenery, `SCENERY_DEFAULT_FLAGS` in `skeleton/scenery-defaults.ts` (which the render worker
also imports, so it cannot depend on the flag files). `default-flags.test.ts` fails if such a
name gains a page file, so it moves into that file's `defaults`.

```ts
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'audio',                 // ?flags=audio; lower-case letters, digits, dashes
  task: 'audio-skeleton',        // docs/tasks/<task>.md
  turnsOn: 'wind sound from the AudioWorklet',
  // Optional: on by default, and its name reaches the workers. See the paragraph above.
  // defaults: { group: 'living-ring', order: 10 },
  // Optional: where the settings UI (the Flag Hub) lists it. Without one it still appears,
  // under "Other Registered Flags", labelled from its name and described by `turnsOn`.
  hub: {
    label: 'Audio',
    milestone: 'm2-craft-audio',   // an id from FLAG_HUB_MILESTONES in @arcward/ui
    description: 'Wind from the AudioWorklet',   // optional; defaults to turnsOn
    implies: [],                   // optional; flags switched on together with this one
  },
  // Optional, before boot: change AppOptions (e.g. sharedMemory).
  configure(opts) {},
  // Optional, after the workers start. Import heavy code here, dynamically: every flag
  // file is in the page's main bundle. Return a function to switch it off, if any.
  apply(app) {
    let stop: (() => void) | undefined;
    void import('@arcward/audio').then((a) => { stop = a.startAudio(/* ... */); });
    return () => stop?.();
  },
};
export default flag;
```

`app` (`App` in `app.ts`) gives you the obs hub, the address and ring spec, whether
snapshots are shared, and the `render` and `sim` channels (add listeners with `.on`).
A flag that throws in `apply` is reported through obs (`flag.apply`) and the rest of the
page keeps running. The skeleton's browser test fails if two files claim one name or a
file has no default export.

One flag exists today: `copy-snapshots` (`flags/walking-skeleton.ts`), which turns shared
memory off on an isolated page so the copy fallback can be checked anywhere.

## Checking it on your preview

Every push builds a Worker Preview: `https://<branch-slug>-arcward.kinlan-test.workers.dev`
(the branch name with `/` turned into `-`; the link is also on the pull request).

1. Open `/r/<any-ring-name>?flags=<your-flag>`. The M1 render passes (sky, atmosphere,
   terrain) are on by default (`SKELETON_DEFAULT_FLAGS` in `wire.ts`; `?flags=no-<flag>`
   turns one off, `?flags=debug-grid` adds the debug grid), sim's
   player controller stands you on the ground at eye height, and a hint shows once the
   first frame is drawn. If no frame arrives in 8 s, the page says so instead of staying
   black. The line at the bottom shows walk or fly, speed, height and place.
2. **W A S D** walk; **F** flies (Space up, C down, scroll for speed).
   Click to lock the pointer and look; **W A S D** move; a gamepad's left stick moves, the
   right stick looks, **Y** toggles fly.
3. In DevTools: `crossOriginIsolated` must be `true`; Sources shows the `render`, `sim` and
   `gen0` workers.
4. Add `copy-snapshots` to the flags: everything must behave the same.
5. Telemetry from previews lands in the D1 database `arcward_obs_preview` (tables `spans`,
   `hists`, `events`, `errors`), with the commit in `build`. Query it from the Cloudflare
   dashboard or the Cloudflare connector, e.g.
   `SELECT thread, name, count(*) FROM hists WHERE build = '<12-char sha>' GROUP BY 1, 2`.

## Tests

`apps/web/src/skeleton/skeleton-{shared,copy}.browser.test.ts` start the page headless
three ways (isolated, isolated with `copy-snapshots`, not isolated), send keyboard,
pointer and gamepad input, and check that sim's view moves and turns. When the browser
can present WebGPU frames, the input tests also require the canvas screenshot to change.

### Linux software rendering

If the view turns but the screenshots stay identical, run with `DEBUG=pw:browser`.
Repeated `Unable to initialize SkSurface` errors with a SwiftShader WebGPU adapter can
mean that Chromium's Vulkan compositor cannot display the frames (#5589). A successful
first frame in the worker does not rule this out. On a software-only host, select
SwiftShader for Vulkan presentation too. Use the absolute path to the installed Playwright
`chrome-headless-shell` from the debug launch line, not a different browser build:

The wrapper alone leaves the Vulkan loader free to try the system's hardware drivers, for
example on a host whose GPU your account cannot open. Chromium's GPU process can then fail to
start (`Exiting GPU process due to errors during initialization`) and the WebGPU device is lost
(#7475, #7490). Point the loader at the `vk_swiftshader_icd.json` beside the browser binary.

```sh
(
  wrapper=$(mktemp) || exit 1
  trap 'rm -f "$wrapper"' EXIT
  cat >"$wrapper" <<'SH'
#!/bin/sh
exec /absolute/path/to/chrome-headless-shell --use-vulkan=swiftshader "$@"
SH
  chmod +x "$wrapper"
  export ARCWARD_CHROMIUM="$wrapper"
  icd=/absolute/path/to/vk_swiftshader_icd.json
  export VK_DRIVER_FILES="$icd" VK_ICD_FILENAMES="$icd"
  pnpm --filter @arcward/web exec vitest run --project chromium-isolated skeleton-copy.browser skeleton-shared.browser
)
```

Both input tests should pass **without** a `frame presentation not checked` warning.
For the full gate, run `pnpm check` inside the same subshell instead of Vitest so the
shared browser server also gets the switch. Do not use this for hardware GPU checks.

## Real GPU

`node tools/bench/gpu-checks/walking-skeleton.ts` (later `pnpm bench --gpu-check
walking-skeleton`) opens the page from the dev server and prints the adapter, the first
frame time and every thread's histograms as Markdown for the pull request.

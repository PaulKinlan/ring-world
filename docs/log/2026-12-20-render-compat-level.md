# 2026-12-20 render-compat-level (#7359)

Claude Code [claude compat-level], thread "Build the WebGPU compatibility level". Task
`docs/tasks/render-compat-level.md`, decision `2026-12-20-build-a-compatibility-level`,
design 50. Builds on #7356 (flat, either), #7357 (device limits) and #7358 (depth copy).

## What was done

- `packages/render/src/compat-level/` (the task's folder):
  - `COMPAT_LEVEL_PASSES`, the cut-down list as data: `atmosphere-hifi`, `shadows`,
    `prepass`, `terrain`, `horizon-skirt`, `trees`, `groundcover`, `hifi-sky`,
    `arch-optics`, `galactic-band`, `scene-copy`, `water`, `atmo-hifi-apply`, `resolve`,
    `post`. It starts from the audit's suggestion and adds the passes those depend on
    (the atmosphere's look-up tables, the prepass, the scene copy) and three that were
    already clean (horizon skirt, arch optics, galactic band). Left out: clouds, ambient
    occlusion, contact shadows, reflections, models, fauna, ecology, weather and the
    scenery passes.
  - `selectCompatSlots(slots, flags, ring, deviceLimits)`: the listed passes the flags
    enable, less those the device cannot give enough vertex-stage storage
    (`unsupportedPasses` from #7357), plus the depth copy.
  - `COMPAT_LEVEL_FLAG = 'compat-level-render'`: the render flag that starts the renderer at the
    level. The page will add it when only a compatibility adapter exists (#7360).
- Hooks in the renderer, the smallest that make it work (files outside the task's folder,
  named in the pull request):
  - `RendererOptions.featureLevel` (`frame/renderer-shared.ts`); at `compatibility` boot
    runs in one stage, so the depth copy is mounted with the passes that read it.
  - `frame/renderer-device.ts`: `createGpu(gpu, { featureLevel })`.
  - `frame/renderer-passes.ts`: on a compatibility level the candidate slots come from
    `selectCompatSlots`, and the depth copy is added to the slots.
  - `worker.ts`: `?flags=compat-level-render` sets `featureLevel: 'compatibility'`.
- No new quality preset: the level is the pass list on a compatibility device, at the
  quality the page asks for (Low on such machines), so `packages/core` is unchanged.

- Review note on #7358 (PR 7399): a depth reader must not keep a bind group made before the
  copy exists. The depth copy (order 155) encodes before every reader in a frame, and the
  readers' bind-group caches (`water/pass-draw.ts`, `resolve/pass-gpu.ts`,
  `atmosphere-hifi/apply-pass.ts`) are now keyed on the view actually bound
  (`sceneDepthView`), not on `ctx.depthView`, so a group made in that window is rebuilt as
  soon as the copy exists. On a full device the key is the same view as before.
- `DepthCopyPass` is loaded by a dynamic import from the compatibility slot, so full devices
  never download it.

## Tests

- `compat-level/list.test.ts` (Node, 6): every listed id is a real pass folder; world,
  sky, arch and water are in, scenery out; at most 3 vertex-stage storage buffers;
  selection by flags, by device limits, depth copy always kept.
- `compat-level/level.browser.test.ts` (2): a Renderer at `compatibility` with every
  listed pass's flag on (and clouds, reflections and ambient occlusion too) mounts the
  list and the depth copy, leaves the others out, and draws 8 frames with **no
  validation errors** on a compatibility device; a full device with the same stand-ins
  never selects the list.
- The pass-by-pass audit of the list with the depth copy in front of each pass is in the
  #7358 log: 0 errors on every listed pass.

## In the game (container)

`/r/amber-hollow?q=low&flags=compat-level-render` (then named `compat-level`), 640 x 360, headless Chromium 158:

- SwiftShader Vulkan: boot mounts exactly the list plus `compat-depth-copy`
  (`render.stage1_init`), and the picture has terrain, trees, ground cover, sky and arch
  (project files `compat-level/`). In this browser a compatibility request from the
  render worker came back as a full device (`featureLevel: core` in the `gpu` event, unlike
  the same request from a page), so this run shows the level's picture but not its
  restrictions; the browser test above covers those.
- SwiftShader OpenGL ES (compatibility-only adapter): the device is a real compatibility
  device (`featureLevel: compatibility`, vertex storage 3), but headless canvas present
  loses it every time, as it does for any page on that adapter here, so no screenshot.
- Frame time: GPU p50 about 5 to 6 ms at 640 x 360 for the list against 5.8 ms for the
  normal Low set, both on a software GPU, which says nothing about a real phone. The first
  real number should come from `/bench/phone/` on an old Android phone.

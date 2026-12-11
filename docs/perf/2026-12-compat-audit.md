# WebGPU compatibility mode: what breaks in the renderer (December 2026)

Task `render-compat-audit` (#4919), idea W10 "Reach more machines", design
`docs/design/50-reach-more-machines.md`. Written by Claude Code (Fable 5.2) on 2026-12-11,
on `main` at `01d191a`. It fixes nothing; it says what a compatibility level would take.

## The short answer

- Today **81 of the 88 default-on passes fail** on a compatibility-mode device, and the
  game would draw nothing useful. The same 88 passes give no errors at all on a full
  WebGPU device (the control run), so every failure below is a compatibility restriction.
- They fail for **three reasons only**, plus two more that affect the reflections pass
  alone. None of them is a deep redesign:

  | Restriction | Passes | Fix | Size |
  | --- | --- | --- | --- |
  | Storage buffers in the vertex stage (default limit 0) | 43 | Ask for the adapter's limit when the device is made (most need 1, `trees` needs 3). Where the adapter itself offers 0, the pass is cut or moved to instance vertex buffers. | S for the request; M per pass that must be rewritten |
  | `@interpolate(flat)` | 23 (16 places in the source) | Write `@interpolate(flat, either)`. Also valid in full WebGPU. | S |
  | `textureLoad` on a depth texture | 37 | Give passes scene depth as an `r32float` copy made once a frame, and read that. The shared declarations are in `packages/render/src/frame/hifi-hooks.ts`; each pass changes its binding type. | M |
  | Depth texture with a plain sampler; two mip views of one texture in one dispatch | 1 (`reflections`) | Leave reflections out of a compatibility level. | none |

- With the first two fixed (tried here as a what-if, see "Method"), **50 of 88 passes are
  clean**, among them terrain, trees, models, ground cover, shadows and post. The other 38
  all wait on the depth read.
- **Recommendation: worth building, but not yet.** The work is about two small and two
  medium tasks, not the large one design 50 feared. What is not known is whether anyone
  would be rescued and how fast such machines are. Choice RM1's default stands: turn the
  `compat-request` check on, collect a week of `web.gpu.compat` events, then decide. The
  draft tasks are at the end.

## The restrictions

Compatibility mode is WebGPU with the restrictions below, so that it can run on OpenGL ES
3.1 and Direct3D 11. A page asks for it with
`navigator.gpu.requestAdapter({ featureLevel: 'compatibility' })`. If the hardware can do
full WebGPU the browser still returns a full adapter; the device enforces the restrictions
unless the feature `core-features-and-limits` is requested.

Sources, read on 2026-12-11:

- WebGPU specification: https://www.w3.org/TR/webgpu/ (feature `core-features-and-limits`).
- Chrome 146 notes: https://developer.chrome.com/blog/new-in-webgpu-146
- Intent to ship: https://groups.google.com/a/chromium.org/g/blink-dev/c/N3RlLGCOTJ4
- The restriction list, with examples:
  https://webgpufundamentals.org/webgpu/lessons/webgpu-compatibility-mode.html

Restrictions (those the renderer hits are in bold):

- **No storage buffers or storage textures in vertex shaders by default**
  (`maxStorageBuffersInVertexStage` and `maxStorageTexturesInVertexStage` are 0; 4 each in
  the fragment stage). More can be requested, up to what the adapter offers.
- **`@interpolate(flat)` and `@interpolate(flat, first)` are not supported**; use
  `flat, either`. `@interpolate(linear)` and `sample` interpolation are not supported.
- **`textureLoad` does not work on depth textures.**
- **Depth textures cannot be used with non-comparison samplers.**
- **Texture views used in one draw or dispatch cannot differ in aspect or mip level.**
- A sampled texture has one view dimension, fixed at creation
  (`textureBindingViewDimension`); a bind group cannot bind a subset of array layers.
- No `cube-array` views.
- All colour targets of a pipeline share one blend state.
- No `@builtin(sample_mask)` or `@builtin(sample_index)`; no `dpdxFine`, `dpdyFine`,
  `fwidthFine`.
- No `bgra8unorm-srgb`; a texture cannot be viewed as its `-srgb` twin.
- `rgba16float`, `r32float` and integer formats cannot be multisampled.
- `rg32float`, `rg32uint`, `rg32sint` cannot be storage textures.
- No copies of compressed textures to buffers or textures; no texture-to-texture copy of
  multisampled textures. `depthBiasClamp` must be 0.
- At most 16 texture and sampler combinations per stage.
- Lower default limits (compatibility / full): `maxColorAttachments` 4 / 8,
  `maxTextureDimension2D` 4096 / 8192, `maxUniformBufferBindingSize` 16384 / 65536,
  `maxInterStageShaderVariables` 15 / 16, `maxComputeInvocationsPerWorkgroup` 128 / 256,
  `maxComputeWorkgroupSizeX` and `Y` 128 / 256. `vertex_index` and `instance_index` each
  count as a vertex attribute.

Where it exists (the caveat design 50 asked to re-check): Chrome shipped it in Chrome 146
(February 2026) on Android with OpenGL ES 3.1. The Chrome 146 notes say ChromeOS (OpenGL
ES 3.1) and Windows (Direct3D 11) were "being explored"; no later source found on
2026-12-11 says they have shipped. Linux is not on the list: Chromium 158 on Linux gives
a compatibility-only adapter only when started with `--use-webgpu-adapter=opengles`. So
the first playtester's Linux laptop (#4834) would **not** be rescued by this today; the
machines in reach are older Android phones, and later, perhaps, the 31% of Chrome users on
Windows that the intent to ship says lack Direct3D feature level 11.1.

## Method

The harness is `packages/render/src/device/compat-audit.ts` (`auditCompatibility`), with a
small test in `compat-audit.browser.test.ts`.

- It hands the real `Renderer` a `GPU` whose adapters are requested with
  `featureLevel: 'compatibility'`. `createGpu` never asks for `core-features-and-limits`,
  so the device enforces the restrictions even on a full adapter. Each result says
  `enforced: true` only when the device really lacks that feature.
- It records every error of the device: uncaptured ones, and those popped from error
  scopes (the renderer wraps pass set-up in scopes and would send them to obs).
- Each pass runs in a renderer of its own, alone, for three frames at 256 x 144, so an
  error belongs to that pass or to the frame around it. A run with no passes gives the
  frame's own errors (there were none).
- `mode: 'core'` is the control. `limits: 'adapter'` raises the limits to what the adapter
  offers, to see past limit errors. `assumeFlatFixed` rewrites `@interpolate(flat)` to
  `flat, either` before shaders compile, to see past that one too.
- Flags: the 92 flags the bare page (`/`) gives its render worker on a desktop, read from
  the running page on 2026-12-11, which enable 88 passes on ring `amber-hollow`. Quality
  `high` (and `low`, which gave the same result pass for pass).

Runs (headless Chromium 158.0.8127.88, software rendering, about 14 s each):

| Adapter | Mode | Limits | What-if | Passes with errors |
| --- | --- | --- | --- | --- |
| SwiftShader, Vulkan (full adapter) | core | default | | 0 of 88 |
| SwiftShader, Vulkan (full adapter) | compatibility | default | | 81 of 88 |
| SwiftShader, OpenGL ES (compatibility-only adapter) | compatibility | default | | 81 of 88 |
| SwiftShader, Vulkan (full adapter) | compatibility | adapter | | 61 of 88 |
| SwiftShader, OpenGL ES | compatibility | adapter | | 61 of 88 |
| SwiftShader, OpenGL ES | compatibility | adapter | flat fixed | 38 of 88 |
| SwiftShader, Vulkan (full adapter) | core | default | flat fixed | 0 of 88 |

The two adapters agree pass for pass on which restrictions are hit; only the wording of
the errors of `reflections` differs.

The device's limits against the adapter's, on the OpenGL ES adapter: vertex-stage storage
buffers 0 / 16, fragment-stage 4 / 16, colour attachments 4 / 8, 2D texture size 4096 /
8192, uniform binding 16384 / 65536. That adapter has 5 features against the full
adapter's 21: it lacks `timestamp-query` (so no GPU pass timings on such a device),
`float32-filterable`, `rg11b10ufloat-renderable` and `depth-clip-control`, among others.
No error in any run on that adapter came from a missing feature.

To repeat the full run: `pnpm dev`, open any page of it in Chromium started with
`--enable-unsafe-webgpu` (add `--use-webgpu-adapter=opengles --use-angle=swiftshader` for
the OpenGL ES adapter) and call, in the page:

```js
const { auditCompatibility } = await import('/@fs/<repo>/packages/render/src/device/compat-audit.ts');
const { ringSpecFromName } = await import('/@fs/<repo>/packages/ringspec/src/index.ts');
await auditCompatibility({ flags: new Set([/* the render worker's flags */]),
  ring: ringSpecFromName('amber-hollow').spec, limits: 'default' });
```

### What the audit cannot see

- **Errors hide behind errors.** A pass whose pipeline is invalid never reaches its
  draw calls. The two what-ifs peel two layers; behind the depth read there may be more
  (the per-draw rules about texture views are the likely ones).
- **Passes draw little here.** There is no worldgen pool and no sim, so terrain has no
  tiles and models no instances. Set-up is validated fully; draw-time rules only partly.
  The real test of each fix is the game itself on a compatibility device.
- **Software adapters are generous.** SwiftShader's OpenGL ES offers 16 vertex-stage
  storage buffers. OpenGL ES 3.1 allows a driver to offer none, and phone drivers often
  do. The `web.gpu.compat` event (#4918) records `maxStorageBuffersInVertexStage` for
  every real compatibility-only visitor, which answers this.
- **Nothing here measures speed.** See "Frame cost".

## Pass by pass

"Today" is the result with the default limits. The other columns say which restrictions
the pass hits, across all runs: the number of vertex-stage storage buffers it uses, whether
it uses `@interpolate(flat)`, and in which shader stage it reads depth with `textureLoad`.

| Pass | Today (default limits) | Vertex storage buffers | Flat interpolation | Depth read with `textureLoad` | Other |
| --- | --- | --- | --- | --- | --- |
| `airglow-limb` | created, its pipeline is invalid |  |  | fragment |  |
| `alpine-spindrift` | created, its pipeline is invalid | 1 | yes |  |  |
| `ambient` | not created |  |  | compute |  |
| `anticrepuscular-rays` | created, its pipeline is invalid |  |  | fragment |  |
| `arch-earthshine` | created, its pipeline is invalid |  |  | fragment |  |
| `arch-optics` | ok |  |  |  |  |
| `artifacts` | not created | 1 | yes |  |  |
| `atmo-hifi-apply` | not created |  |  | fragment |  |
| `atmosphere-hifi` | ok |  |  |  |  |
| `axial-beams` | not created |  |  | fragment |  |
| `banner-clouds` | created, its pipeline is invalid | 1 |  |  |  |
| `blossom-drift` | created, its pipeline is invalid | 1 |  |  |  |
| `brash-ice` | created, its pipeline is invalid | 1 | yes |  |  |
| `building` | not created | 1 |  |  |  |
| `caldera-glow` | created, its pipeline is invalid | 1 | yes |  |  |
| `canopy-mist` | created, its pipeline is invalid | 1 | yes |  |  |
| `canyon-shimmer` | created, its pipeline is invalid | 1 |  |  |  |
| `caves-lighting` | not created |  |  | fragment |  |
| `cirrus-wisps` | created, its pipeline is invalid |  |  | fragment |  |
| `cliff-spray` | created, its pipeline is invalid | 1 |  |  |  |
| `cloud-glory` | created, its pipeline is invalid |  |  | fragment |  |
| `cloud-virga` | created, its pipeline is invalid | 1 | yes |  |  |
| `clouds` | not created | 1 |  | compute |  |
| `coastal-surf` | not created | 1 | yes |  |  |
| `contact-shadows` | created, its pipeline is invalid |  |  | compute |  |
| `craft` | not created | 1 | yes |  |  |
| `diamond-dust` | created, its pipeline is invalid | 1 |  |  |  |
| `digging` | not created | 1 |  |  |  |
| `dune-saltation` | created, its pipeline is invalid | 1 | yes |  |  |
| `echo-stones` | not created | 1 | yes |  |  |
| `ecology` | not created |  |  | vertex |  |
| `endcap-veil` | not created |  |  | fragment |  |
| `fauna` | not created | 1 |  |  |  |
| `fog-bow` | created, its pipeline is invalid |  |  | fragment |  |
| `galactic-band` | ok |  |  |  |  |
| `gegenschein` | not created |  |  | fragment |  |
| `geothermal-plumes` | created, its pipeline is invalid | 1 |  |  |  |
| `glacier-calving` | created, its pipeline is invalid | 1 |  |  |  |
| `gorge-spraybows` | created, its pipeline is invalid | 1 | yes |  |  |
| `green-flash` | created, its pipeline is invalid |  |  | fragment |  |
| `groundcover` | not created | 1 |  |  |  |
| `halo-sundogs` | not created |  |  | fragment |  |
| `hifi-sky` | not created |  | yes |  |  |
| `horizon-skirt` | ok |  |  |  |  |
| `iceberg-drift` | created, its pipeline is invalid | 1 |  |  |  |
| `lagoon-shafts` | not created | 1 | yes |  |  |
| `langmuir-foam` | created, its pipeline is invalid | 1 | yes |  |  |
| `lenticular-caps` | created, its pipeline is invalid | 1 |  |  |  |
| `lunar-moonbow` | created, its pipeline is invalid |  |  | fragment |  |
| `micro-life` | not created |  |  | vertex |  |
| `models` | not created | 2 | yes |  |  |
| `nacreous-clouds` | created, its pipeline is invalid |  |  | fragment |  |
| `noctilucent-clouds` | created, its pipeline is invalid |  |  | fragment |  |
| `oneill-mirror-glint` | not created |  |  | fragment |  |
| `parhelic-circle` | created, its pipeline is invalid |  |  | fragment |  |
| `post` | created, its pipeline is invalid | 1 |  |  |  |
| `prepass` | ok |  |  |  |  |
| `reflections` | created, its pipeline is invalid |  |  |  | depth with a plain sampler; two views of one texture in one dispatch |
| `resolve` | not created |  |  | fragment |  |
| `river-rapids` | created, its pipeline is invalid | 1 |  |  |  |
| `salt-mirage` | created, its pipeline is invalid | 1 |  |  |  |
| `sand-devils` | created, its pipeline is invalid | 1 | yes |  |  |
| `scene-copy` | ok |  |  |  |  |
| `sea-phosphor` | created, its pipeline is invalid | 1 |  |  |  |
| `sea-smoke` | created, its pipeline is invalid | 1 |  |  |  |
| `shadows` | created, its pipeline is invalid |  | yes |  |  |
| `signal-cairns` | not created |  |  | vertex |  |
| `sky-delighters` | not created |  | yes |  |  |
| `sky-living-artefact` | not created |  | yes |  |  |
| `sky-rainbow` | not created |  |  | fragment |  |
| `summit-alpenglow` | created, its pipeline is invalid | 1 | yes |  |  |
| `sun-glitter` | created, its pipeline is invalid | 1 |  |  |  |
| `sun-pillars` | not created |  |  | fragment |  |
| `surfaces` | ok |  |  |  |  |
| `tangent-halo` | created, its pipeline is invalid |  |  | fragment |  |
| `terrain` | not created | 1 | yes |  |  |
| `trees` | not created | 3 | yes |  |  |
| `twilight-arch` | created, its pipeline is invalid |  |  | fragment |  |
| `underground-caves` | not created |  |  | vertex |  |
| `upper-sprites` | created, its pipeline is invalid |  |  | fragment |  |
| `valley-mist` | created, its pipeline is invalid |  |  | fragment |  |
| `volcanic-embers` | created, its pipeline is invalid | 1 |  |  |  |
| `water` | not created | 1 |  | vertex |  |
| `water-caustics` | not created | 1 | yes |  |  |
| `waterfalls` | not created | 3 |  | fragment |  |
| `weather` | not created |  |  | fragment |  |
| `weather-terminator` | not created |  |  | fragment |  |
| `world-markings` | not created | 1 |  | vertex |  |

Clean today (7): `arch-optics`, `atmosphere-hifi`, `galactic-band`, `horizon-skirt`,
`prepass`, `scene-copy`, `surfaces`. The renderer's own frame (targets, tone map, output)
is clean too.

## A cut-down pass list for a compatibility level

A level below Low: the world, its sky and its water, without the scenery effects.

| Pass | Needs |
| --- | --- |
| frame, `prepass`, `scene-copy`, `surfaces`, `atmosphere-hifi` | nothing |
| `hifi-sky` | flat fix |
| `terrain` | vertex storage limit of 1, flat fix |
| `trees` | vertex storage limit of 3, flat fix; or left out |
| `groundcover` | vertex storage limit of 1; or left out |
| `water` | vertex storage limit of 1, depth copy |
| `shadows` | flat fix; or left out |
| `atmo-hifi-apply`, `resolve` | depth copy |
| `post` | vertex storage limit of 1 |

Left out: `clouds`, `ambient` (budgeted at 0 ms on the laptop tier), `contact-shadows`,
`reflections`, `models`, `fauna`, `ecology`, weather, and the scenery passes.
Any of them can come back once it is clean, at the level's frame budget.

## Frame cost (an estimate, not a measurement)

No real GPU was available, and a compatibility-only machine less so. From the laptop
budgets in `docs/design/34-rendering-pipeline.md` (1080p output, laptop reference GPU),
the list above is: prepare 0.4, sky 0.5, prepass 0.4, terrain 1.8, trees and ground cover
1.3, water 0.6, atmosphere 0.4, resolve and post 0.7, shadows 0.6: **6.7 ms**, or
**4.8 ms** without trees, ground cover and shadows, against today's laptop total of 7.8.

A machine that only has compatibility mode is slower than the laptop reference, by a
factor nobody here has measured; three to five times is a guess. At half the laptop
tier's internal resolution per axis (a quarter of the pixels), the pixel-bound two thirds
of that cost falls to a quarter, which puts the short list at roughly 2 to 3 ms on the
reference and so somewhere near 7 to 15 ms on such a machine: playable at 30 frames a
second, perhaps 60, if the guess holds. The first real number should come from the phone
report page (`/bench/phone/`) on an old Android phone once a level exists.

## Recommendation

1. **Do not build the level yet.** Turn `compat-request` on by default (a card for Paul
   is open) and read a week of `web.gpu.compat` events: how many failed visitors are
   `compatOnly`, and what `maxStorageBuffersInVertexStage` their adapters offer.
2. **If more than a handful are, build it.** The audit says the cost is modest and the
   fixes are also valid full WebGPU, so they cannot make today's game worse.
3. **If nearly none are, stop here.** Today compatibility mode means older Android
   phones; revisit when Chrome ships it on Windows Direct3D 11.

Draft task ids, in order, if the answer is "build it":

| Draft id | Size | What |
| --- | --- | --- |
| `render-compat-flat-either` | S | `@interpolate(flat, either)` in the 16 places; the audit's what-if becomes the test |
| `render-compat-device-limits` | S | `createGpu` takes a feature level and asks for the storage limits the passes need, up to the adapter's |
| `render-compat-depth-copy` | M | Scene depth as an `r32float` copy for passes to read; shared declarations first, then the passes of the cut-down list |
| `render-compat-level` | M | A fifth quality level under Low with the cut-down list, chosen when only a compatibility adapter exists; `compat-audit` run over that list must be clean |
| `web-compat-level-offer` | S | The help panel starts the game at that level in place of the "not yet" line |

That is 2 S and 2 M for a first picture on screen, plus an S for the way in.

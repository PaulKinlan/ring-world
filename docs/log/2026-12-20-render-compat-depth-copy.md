# 2026-12-20 render-compat-depth-copy (#7358)

Claude Code [claude compat-level], thread "Build the WebGPU compatibility level". Task
`docs/tasks/render-compat-depth-copy.md`, decision `2026-12-20-build-a-compatibility-level`,
design 50. Builds on `render-compat-device-limits` (#7357, PR 7363).

## What was done

- `packages/render/src/frame/depth-copy.ts`:
  - `DepthCopyPass` (order 155, right after the prepass). On a compatibility device it
    copies `ctx.targets.sceneDepthTexture` into an `r32float` texture once a frame. It
    cannot read depth in a shader either (that is the restriction), so it uses two copies
    and no draw: the depth aspect to a staging buffer (rows padded to 256 bytes), then the
    buffer to the `r32float` texture. Allocates only when the depth target changes size.
    On a full device (`featureLevelOf(device)` is `core`) it does nothing at all: no draw,
    no copy, no allocation. `force: true` runs it anyway, for the comparison test.
- Size: the Frame-1 `default-passes` chunk budget caught the first version (+896 B gz). So
  the helpers are split three ways: `frame/scene-depth.ts` (what every depth reader imports:
  layout entry, view, and `adaptSceneDepthWgsl`, which returns the shader unchanged on a full
  device), `frame/scene-depth-compat.ts` (the WGSL helper and the rewrite; `createGpu`
  imports it and calls `registerSceneDepthCompat()` only on a compatibility device, a named
  call because `sideEffects: false` let the bundler drop a bare import), and
  `frame/depth-copy.ts` (the pass). Net +136 B gz (188,011 -> 188,147); the budget moves to
  188,200 in `tools/check/src/ratchets/bundle-budget.ts`, as #7356 did.
- `packages/render/src/frame/scene-depth.ts`:
  - `sceneDepthView(device, depthView)`: the copy on a compatibility device, `depthView`
    itself on a full one. `sceneDepthLayoutEntry(device, binding, visibility)`: `depth`
    or `unfilterable-float`.
  - `sceneDepthWgsl(level)` and `adaptSceneDepthWgsl(code, level, names)`: on a full
    device the shader comes back byte for byte (no hash lock or golden moves); on a
    compatibility device the named textures are declared `SceneDepthTexture`,
    `textureLoad(t, px, l)` becomes `sceneDepthLoad(t, px)` and `textureGather(t, s, uv)`
    gathers component 0 of the copy.
- `packages/render/src/wgsl/depth-copy.wgsl`: `alias SceneDepthTexture` and
  `sceneDepthLoad`. The task asked for a pipeline constant to choose between the depth
  texture and the copy; WGSL override constants cannot change a binding's type, so the
  choice is made when the shader text is built, from the device's level.
- The cut-down list's depth readers switched (task step 3; these files belong to other
  tasks, and they change only on a compatibility device):
  - `atmosphere-hifi/apply-pass.ts` (`atmo-hifi-apply`): layout entry, shader, bind group.
  - `water/shaders.ts`, `water/pass-pipelines.ts`, `water/pass-draw.ts`: both depth
    bindings (lit water and the underwater fog), both shaders.
  - `resolve/pass-gpu.ts`, `resolve/pass-seed.ts`: the fragment and compute layouts, the
    resolve, compute, compute-motion and seed shaders (they gather depth with the
    nearest, non-filtering sampler, which also suits the `r32float` copy).

What a compatibility device sees: depth as the prepass left it. Passes after the prepass
that write depth (water's surface, for example) are not in the copy. On the cut-down list
that only touches the resolve's depth dilation, which falls back to the opaque depth.

## Tests

- `depth-copy.test.ts` (Node, 11): order and format; no draw, copy or allocation on a full
  device; two copies and no draw on a compatibility device, one allocation, a new one on
  resize; padded rows; the WGSL helper and layout entry for each level; the shader rewrite
  leaves a full device's shader byte for byte and rewrites only the named textures.
- `depth-copy.browser.test.ts` (2, SwiftShader): the copy equals the depth texture
  exactly (67 x 9 slanted triangle, more than ten distinct depths, forced on a full
  device), and a compute shader built with the helper reads the same values from the
  depth texture (full device) and from the copy (compatibility device), with no
  validation errors.
- The water, resolve and atmosphere-hifi Node suites (235 tests, WGSL hash locks included)
  pass unchanged.

## Audit

Same set-up as the #7357 log (SwiftShader OpenGL ES, compatibility-only adapter, 83
default passes at `high`, the limits `createGpu` asks for at `compatibility`; driver and
results in project files `compat-audit/2026-12-20/`, `pair-` prefix), with
`DepthCopyPass` running in front of each pass:

- **The cut-down list is clean**: `prepass`, `hifi-sky`, `terrain`, `trees`,
  `groundcover`, `water`, `shadows`, `atmo-hifi-apply`, `resolve`, `post`, `scene-copy`
  (and `atmosphere-hifi`, `surfaces`, `horizon-skirt`, `arch-optics`, `galactic-band`):
  0 errors each. Depth-read count for the list: 0 (was 3: water, atmo-hifi-apply, resolve).
- 62 of 83 default passes are clean (59 before the copy). The 21 left are outside the
  list: 19 still read depth directly (`ambient`, `arch-earthshine`, `caves-lighting`,
  `clouds`, `contact-shadows`, `ecology`, `inscriptions`, `micro-life`,
  `noctilucent-clouds`, `signal-cairns`, `sun-shafts`, `transit-ride`, `twilight-arch`,
  `underground-caves`, `valley-mist`, `waterfalls`, `weather-terminator`, `weather`,
  `world-markings`), `reflections` uses depth with a plain sampler and two views in one
  dispatch, and `hero-landmarks` binds a 2D view of a 2D-array texture
  (`textureBindingViewDimension`). They are listed in #7395; each is the same
  three-line switch as the passes above.

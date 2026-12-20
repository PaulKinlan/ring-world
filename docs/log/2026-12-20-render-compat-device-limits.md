# 2026-12-20 render-compat-device-limits (#7357)

Claude Code [claude compat-level], thread "Build the WebGPU compatibility level". Task
`docs/tasks/render-compat-device-limits.md`, decision
`2026-12-20-build-a-compatibility-level`, design 50. On `main` at `9b9164e`.

## What was done

- `packages/render/src/device/feature-level.ts` (new, pure, Node-tested):
  - `FeatureLevel = 'core' | 'compatibility'`, `deviceFeatureLevel(requested, features,
    limits)`: core when the device has `core-features-and-limits`; otherwise compatibility
    in a browser that knows compatibility mode (its devices report
    `maxStorageBuffersInVertexStage`), whatever was asked for; otherwise what was asked for.
    Checked in Chromium 158: a core request's device has the feature, a compatibility
    request's does not (on both the Vulkan and the OpenGL ES adapter).
  - `PASS_VERTEX_STORAGE`: the vertex-stage storage buffers each pass binds, measured by the
    audit below (36 passes; `trees` and `waterfalls` 3, `models` 2, the rest 1; no pass
    binds a storage texture in its vertex stage).
  - `neededVertexStorage(passes)`, `vertexStorageRequiredLimits(level, adapterLimits,
    passes)` (nothing at `core`; at `compatibility` the most any pass needs, capped at the
    adapter), `unsupportedPasses(limits, passes)` (the passes that need more than a device
    or adapter allows, for `render-compat-level` to leave out).
  - `CORE_DEFAULT_LIMITS` / `coreDefaultRequiredLimits`: at `compatibility`, the limits
    compatibility mode lowers are raised back to the full WebGPU defaults, capped at the
    adapter. Not in the task's wording, but the audit showed `trees` failing on a compute
    workgroup of 256 (compatibility default 128) once its storage limit was met, and these
    are the same kind of limit. `featureLevelRequiredLimits` merges both.
- `packages/render/src/device/device.ts`: `createGpu(gpu, { featureLevel, passes })`.
  Default `core`: the adapter and device requests are exactly as before (test). At
  `compatibility` the adapter is requested with `featureLevel: 'compatibility'` and the
  device with `featureLevelRequiredLimits`. `Gpu.featureLevel` says what the device runs
  at; the `gpu` telemetry event carries `featureLevel`, and on a compatibility device the
  two vertex-stage storage limits are recorded beside the other limits. `createGpu` still
  never asks for `core-features-and-limits` (the audit relies on that).
  `featureLevelOf(device)` (with `registerDeviceFeatureLevel`) gives a pass the level of the
  device it was handed, for `render-compat-depth-copy` to choose its bindings.
- Tests: `feature-level.test.ts` (new, 14) and four new cases in `device.test.ts` (core
  request unchanged; compatibility asks for the adapter level and the limits; never more
  than the adapter offers; a compatibility request upgraded to core reports core).

Not done here (other tasks): choosing the level and the pass list (`render-compat-level`
uses `unsupportedPasses`); the renderer still calls `createGpu` at `core`.
`src/index.ts` does not export the new names yet: `render-compat-level` is in the same
package and `web-compat-level-offer` will add what it needs.

## The audit with adapter limits

Headless Chromium 158, `--enable-unsafe-webgpu --use-webgpu-adapter=opengles
--use-angle=swiftshader` (SwiftShader OpenGL ES, a compatibility-only adapter), ring
`amber-hollow`, quality `high`, three frames per pass at 256 x 144. Flags: today's bare
`/r/amber-hollow` render-worker flags (47, read from the running page; a software adapter
starts with the lighter set) together with the 92 of the 2026-12-11 audit: 103 flags, 83
passes. Driver and raw results: project files `compat-audit/2026-12-20/`.

| Limits | Passes with errors | Vertex-storage errors | `@interpolate(flat)` | Depth read |
| --- | --- | --- | --- | --- |
| default (as the game would get today) | 59 of 83 | 36 | (hidden behind the limit) | |
| `limits: adapter` (the task's run) | 46 of 83 | 0 | 22 | 24 |
| what `createGpu` now asks for (vertex 3, full defaults) | 46 of 83 | 0 | 22 | 24 |
| the same, with `assumeFlatFixed` | 24 of 83 | 0 | 0 | 24 |

So the limits `createGpu` asks for at `compatibility` clear every limit error the adapter's
full limits clear, pass for pass. With the flat fix (#7356) as well, 59 of 83 passes are
clean and all 24 left read depth (`render-compat-depth-copy`, #7358): `ambient`,
`arch-earthshine`, `atmo-hifi-apply`, `caves-lighting`, `clouds`, `contact-shadows`,
`ecology`, `hero-landmarks`, `inscriptions`, `micro-life`, `noctilucent-clouds`,
`reflections`, `resolve`, `signal-cairns`, `sun-shafts`, `transit-ride`, `twilight-arch`,
`underground-caves`, `valley-mist`, `water`, `waterfalls`, `weather-terminator`,
`weather`, `world-markings`.

### Measuring the table

To fill `PASS_VERTEX_STORAGE`, the audit was also run over every pass folder with its flag
ignored (139 passes, default limits): 36 report `storage buffers used in vertex stage (N)`.
Against the 2026-12-11 table (43): five new ones (`cloud-lightning`, `habitat-lights`,
`hero-landmarks`, `horizon-cues`, `inscriptions`), and twelve that no longer report it
(`banner-clouds`, `brash-ice`, `caldera-glow`, `canyon-shimmer`, `diamond-dust`,
`glacier-calving`, `gorge-spraybows`, `iceberg-drift`, `sea-phosphor`, `sea-smoke`,
`summit-alpenglow`, `volcanic-embers`), so they are left out. 56 flag-only passes never
came up in that run (they wait on sim or page data a bare renderer lacks) and are not
measured; none is on the cut-down list.

## Check

See the pull request for the `pnpm check` result on its head commit.

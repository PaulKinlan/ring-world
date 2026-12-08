# 00. Shared WGSL & Render-Pass Conventions

Every shader in `@arcward/render` and `@arcward/light` shares one coordinate frame, one
camera projection, one `FrameUniforms` block, and one set of GPU portability rules.

## 1. Pass discovery, ordering, and target lifecycle

Defined by `packages/core/src/render-pass.ts`, `packages/render/src/frame/passes.ts`,
and `docs/decisions/2026-12-08-render-pass-conventions.md`:

- **Discovery:** `import.meta.glob('../*/pass.ts')` loads every `packages/render/src/<feature>/pass.ts`.
  Each module default-exports `RenderPassFactory` (`() => RenderPass`). Exporting
  `export const flag = '<name>';` gates the pass behind `?flags=<name>` (keeps unflagged
  `renderer.browser.test.ts` clean while features are in development).
- **Order:** `PASS_ORDER = { sky: 100, terrain: 200, atmosphere: 300, debug: 900 }`.
  Diagnostic passes such as `DepthProbePass` (`order = 250`) slot between existing passes.
- **Target clear:** `Renderer.frame()` clears `scene colour` (`rgba16float`) to `(0, 0, 0, 1)`
  and `scene depth` (`depth32float`) to `0.0` before the first pass runs. Every pass MUST open
  its own render pass with `loadOp: 'load'` (and `depthLoadOp: 'load'` when attaching depth).
- **Fault isolation:** Any pass that throws in `init`, `setRing`, or `encode` is dropped for the
  rest of the session with an `obs.error(..., { kind: 'render.pass' })` report; the frame is
  abandoned cleanly and subsequent frames continue with the remaining passes.
- **Zero per-frame allocation:** Pre-allocate `GPURenderPassDescriptor`, attachment objects,
  typed scratch arrays, and cached `GPUBindGroup` instances (recreating a bind group only when
  the bound buffer or texture generation changes).

## 2. Coordinate frame, winding, and reversed-Z projection

Defined in `packages/render/src/frame/camera.ts` and `docs/design/21-player-movement-and-camera.md`:

### Camera-relative local frame

The camera is always at `(0, 0, 0)` of the view frame (`viewProj` has zero translation):

| Axis | Meaning | Direction |
| --- | --- | --- |
| `+x` | Along the ring (`+s`) | Spinward tangent to the inner cylinder at the camera |
| `+y` | Across the ring (`+u`) | Parallel to the ring axis (`-W/2` south rim to `+W/2` north rim) |
| `+z` | Local up (`+h`) | Radially inward toward the ring axis (opposite apparent gravity) |

Camera orientation (`yaw = 0, pitch = 0` looks along `+s`; positive `yaw` turns right toward `+u`;
positive `pitch` pitches up toward `+z`):

```text
forward = ( cos(pitch)*cos(yaw),  cos(pitch)*sin(yaw),  sin(pitch) )
right   = (-sin(yaw),             cos(yaw),             0          )
up      = (-sin(pitch)*cos(yaw), -sin(pitch)*sin(yaw),  cos(pitch) )
```

Because `right = (-sin yaw, cos yaw, 0)` puts `+u` on screen-right when looking along `+s` with
`+z` up, the camera frame is **left-handed** (`cross(forward, right) = up`, `det(V) = -1`).
The view matrix mirrors handedness:

- **Front-face winding is clockwise on screen:** every culled geometry pipeline MUST set
  `primitive: { frontFace: 'cw', cullMode: 'back' }`.
- For a height-field surface over `(s, u)` with normal `(0, 0, +1)`, a triangle `(v00, v10, v11)`
  with `+s` and `+u` edges produces `(v10 - v00) × (v11 - v00) = +z` in world space and winds
  **clockwise** on screen.

### Infinite reversed-Z depth (`NEAR_M = 0.05`)

`viewProjection()` builds `P * V` with `f = 1 / tan(fovY / 2)`, `fa = f / aspect`, and `n = 0.05`:

- `clip.x = fa * dot(right, p)`
- `clip.y = f * dot(up, p)`
- `clip.z = n` (`0.05`)
- `clip.w = dot(forward, p)`

Therefore NDC depth is `z_ndc = 0.05 / dot(forward, p)`:
- Near plane (`0.05 m`) maps to `depth = 1.0`.
- Infinity maps to `depth = 0.0` (clear value).
- Depth test MUST use `depthCompare: 'greater'` (or `'equal'` for M1.5 post-prepass opaque shading).
- Unprojecting any pixel `(px, py)` with depth `d > 0` into camera-relative metres:

```wgsl
let ndcX = ((f32(px) + 0.5) * frame.viewport.z) * 2.0 - 1.0;
let ndcY = 1.0 - ((f32(py) + 0.5) * frame.viewport.w) * 2.0;
let unproj = frame.invViewProj * vec4<f32>(ndcX, ndcY, d, 1.0);
let camRelPos = unproj.xyz / unproj.w;
```

Passing `d = 1.0` gives a point on the near plane, so `normalize(unproj.xyz / unproj.w)` is the
exact unit camera-relative view ray (used by `sky.wgsl` and `debug-grid`).

## 3. `FrameUniforms` (`@group(0) @binding(0)`, 528 bytes)

Defined in `packages/core/src/frame-uniforms.ts` (`FRAME_UNIFORMS_WGSL`, `FRAME_UNIFORMS_BYTES = 528`,
`FRAME_UNIFORM_FLOATS = 132`). Prepend `FRAME_UNIFORMS_WGSL` to every pass shader and bind
`ctx.frameUniforms` at `@group(0) @binding(0)`. The first ten fields (304 bytes) are M1's and
never move; the eight after `time` were added for the M1.5 pipeline by `contract-render-hifi`
(#151), and hold neutral values until the M1.5 frame loop writes them:

| Field | WGSL Type | Float Offset | Byte Offset | Size (B) | Contents |
| --- | --- | ---: | ---: | ---: | --- |
| `viewProj` | `mat4x4<f32>` | 0 | 0 | 64 | Camera-relative column-major `P * V` (no translation) |
| `invViewProj` | `mat4x4<f32>` | 16 | 64 | 64 | Exact inverse of `viewProj` (computed in float64) |
| `originToCamera` | `vec4<f32>` | 32 | 128 | 16 | `xyz`: camera minus floating origin (`m`, local frame, `<= 1000 m`); `w`: camera `h` (`m`) |
| `ring` | `vec4<f32>` | 36 | 144 | 16 | `x`: `radiusM`, `y`: `widthM`, `z`: `rimWallHeightM`, `w`: `gravityG` |
| `cameraRing` | `vec4<f32>` | 40 | 160 | 16 | `x`: camera angle `[0, 2π)` rad, `y`: `u` (`m`), `z`: `h` (`m`), `w`: `sNorm` `[0, 1)` |
| `sunDir` | `vec4<f32>` | 44 | 176 | 16 | `xyz`: unit star direction in camera local frame; `w`: `sunVisible` (`0..1`) |
| `sunColor` | `vec4<f32>` | 48 | 192 | 16 | `rgb`: linear star radiance; `w`: `star.angularRadiusRad` |
| `light` | `array<vec4<f32>, 4>` | 52 | 208 | 64 | Scheme-specific 16-float block packed by `@arcward/light` `lightUniforms()` |
| `viewport` | `vec4<f32>` | 68 | 272 | 16 | `width`, `height`, `1/width`, `1/height` (framebuffer pixels) |
| `time` | `vec4<f32>` | 72 | 288 | 16 | `x`: seconds into local day, `y`: day fraction `0..1`, `z`: frame index, `w`: exposure |
| `prevViewProj` | `mat4x4<f32>` | 76 | 304 | 64 | This frame's camera-relative position to last frame's clip space, no jitter (camera movement folded in). Neutral: `viewProj` with this frame's jitter removed |
| `cloudShadow` | `mat4x4<f32>` | 92 | 368 | 64 | Camera-relative position to cloud shadow map uv (`xy` in `0..1`). Neutral: identity |
| `jitter` | `vec4<f32>` | 108 | 432 | 16 | `xy`: this frame's sub-pixel jitter in NDC (already inside `viewProj` and `invViewProj`, as `clip.xy += jitter.xy * clip.w`), `zw`: last frame's. Neutral: `0` |
| `internalSize` | `vec4<f32>` | 112 | 448 | 16 | `width`, `height`, `1/width`, `1/height` of the internal resolution. Neutral: `viewport` |
| `outputSize` | `vec4<f32>` | 116 | 464 | 16 | `width`, `height`, `1/width`, `1/height` of the output after upscaling. Neutral: `viewport` |
| `exposure` | `vec4<f32>` | 120 | 480 | 16 | `x`: this frame's exposure (same as `time.w`), `y`: last frame's, `z`: compensation in stops, `w`: unused |
| `wind` | `vec4<f32>` | 124 | 496 | 16 | `xy`: wind velocity along `+s`, `+u` (`m/s`), `z`: gust strength `0..1`, `w`: wind time (`s`). Neutral: `0` |
| `artDials` | `vec4<f32>` | 128 | 512 | 16 | `hazeScale`, `archBrightness`, `bloom`, `grain`: multipliers, `1` is the designed look. Neutral: `1` |

> **Precision warning on `cameraRing.y`:** On a great ring (`widthM = 1.6e9 m`), `cameraRing.y`
> can reach `±8e8 m` where `f32` ULP is `64 m`. **Never** add or subtract `frame.cameraRing.y`
> in `f32` vertex math; precompute camera-relative bounds (e.g. `±W/2 - view.u`) in float64 on CPU.

## 4. `@arcward/light` uniform block (`frame.light[0..3]`)

Packed by `lightUniforms(spec, timeS, out)` in `packages/light/src/light.ts` and evaluated in WGSL
by `lightSampleAtVec4(l0, l1, l2, sNorm, uNorm)` (`packages/light/src/shader/light-wgsl.ts`):

### Common header (`light[0]`)

| Lane | Meaning |
| --- | --- |
| `light[0].x` | Scheme discriminant: `0` = shadow squares, `1` = orbital, `2` = artificial |
| `light[0].y` | `alpha = max(star.angularRadiusRad, MIN_ALPHA_RAD)` (`MIN_ALPHA_RAD = 1e-6` rad); `<= 0` means light block unpopulated |
| `light[0].z` | `halfWidthOverR = (0.5 * widthM) / radiusM` |
| `light[0].w` | `NIGHT_SKY_FLOOR` (`0.02`) |

### Scheme-specific rows (`light[1..3]`)

| Scheme (`light[0].x`) | `light[1]` (`x, y, z, w`) | `light[2]` (`x, y, z, w`) | `light[3]` |
| --- | --- | --- | --- |
| **0: Shadow squares** (`squares.ts`) | `count`, `plateRadiusM / radiusM`, `0.5 * angularLength`, `slotPhase0` (`fract` in f64) | `2π / count`, `plateRingAngle0` (`[0, 2π)` in f64), `twilightHalf = SQUARES_TWILIGHT_FACTOR * alpha` (`2 * alpha`), `0` | Reserved (`0`) |
| **1: Orbital** (`orbital.ts`) | `cos(tiltRad)`, `sin(tiltRad)`, `spinPhaseRad` (`[0, 2π)` in f64), `tiltRad` | `ORBITAL_TWILIGHT_LO` (`-0.18`), `ORBITAL_TWILIGHT_HI` (`0.35`), `0`, `0` | Reserved (`0`) |
| **2: Artificial** (`light.ts`, extended in `#35`) | `artKind` (`0` = axis-line, `1` = track-sun), `dayFraction` (`0..1`), `condition` (`0..1`), `0` | Extended by `light-artificial` (`#35`) | Extended by `light-artificial` (`#35`) |

## 5. Precision rules for ring-scale WGSL (`docs/design/21`)

A great ring has `circumferenceM ≈ 9.6 × 10¹¹ m` (`radiusM ≈ 1.53 × 10¹¹ m`) and `widthM = 1.6 × 10⁹ m`:

1. **Floating origin (`REBASE_M = 1000 m`):** `Renderer` rebases `ctx.origin` whenever the camera
   moves > `1 km` from it. Vertex passes compute per-tile or per-instance offsets from `ctx.origin`
   in **float64 on CPU** via `deltaAlong()` (exact modular wrap across `s = 0`) before converting to `f32`.
2. **Dimensionless sky math (rule 5):** Full-screen sky/arch passes precompute dimensionless ratios
   (`eh = h / R`, `rc = 1 - eh`, `cCyl = eh * (2 - eh)`, `cAir = (airOverR - eh) * (2 - airOverR - eh)`)
   in float64 on CPU so `1 - rc²` and `rc² - (1 - airOverR)²` never cancel in `f32` when `eh ≈ 10⁻¹¹`.
3. **Cancellation-free inner-cylinder curvature:** Terrain vertices avoid `R - R * cos(θ)` by using:
   - `X = ds * sincSafe(θ) - h * sin(θ)` where `sincSafe(x) = 1 - x²/6 + x⁴/120` for `|x| < 1e-2`
   - `Z = (h - camH) + ds * sincSafe(θ/2) * sin(θ/2) - 2 * h * sin²(θ/2)`
   This stays smooth from small rings (`R ≈ 1.6 × 10⁵ m`) to great rings (`R ≈ 1.53 × 10¹¹ m`).
4. **Uniform control flow for derivatives:** Evaluate `dpdx`, `dpdy`, and `fwidth` **before** any
   branch or `discard` (see `sky.wgsl` `pixAng` and `debug/pass.ts` `miss` discard).

## 6. GPU & driver portability rules (Apple Metal 3 / Dawn / SwiftShader)

Lessons caught on real Apple Silicon (`apple metal-3`) and headless Chromium CI:

| Rule | Cause & Evidence | Required Practice |
| --- | --- | --- |
| **No by-value fixed arrays in helper signatures** | Passing `array<vec4<f32>, 4>` by value to a WGSL function called multiple times in a fragment shader triggers an Apple Metal 3 `MTLCompiler` internal error (`#165`, discovered in `render-sky` `#139`). SwiftShader / Dawn Vulkan CI did **not** catch it. | Unpack `vec4` rows at the call site: call `lightSampleAtVec4(l0, l1, l2, sNorm, uNorm)` instead of `lightSampleAt(frame.light, ...)`. |
| **WGSL reserved keywords** | Identifiers such as `meta` are reserved in WGSL (rejected at shader module creation). | Avoid WGSL reserved words in struct member names (e.g. `tileInfo`, not `meta`). |
| **`r32float` is unfilterable** | `packages/render/src/device/device.ts` does not request `float32-filterable`. | Declare `r32float` bindings with `texture: { sampleType: 'unfilterable-float' }` and sample via `textureLoad` (never `textureSample`). For filterable 1-channel float maps, use `r16float` (as `sky` does for overview heights). |
| **Respect default device limits** | `device.ts` requests default limits (`maxTextureArrayLayers = 256`, `maxTextureDimension2D = 8192` on many devices/SwiftShader). | Always clamp texture-array capacities to `device.limits.maxTextureArrayLayers` (terrain cache) and 2D texture widths to `device.limits.maxTextureDimension2D` (`prepareOverviewBand`). |
| **Metal 3 timestamp elision (`#209`)** | `packages/render/src/device/gpu-timer.ts` currently brackets passes with empty compute passes (`beginComputePass(...).end()`). Apple Metal 3 optimizes away empty compute passes, making `gpu.*` read `0.000 ms`. | Tracked in `#209` (switch to `timestampWrites` on real passes). Until `#209` lands, verify real-GPU budgets on Apple Metal 3 with uncapped frame time (`1000 / fps`) alongside `render.*` CPU histograms. |
| **Drain queues in browser tests** | Submitting dozens of unawaited `r.frame()` calls in a SwiftShader test leaves millions of software vertices queued in Chromium's GPU process, stalling the *next* test's `mapAsync`. | Call `await r.device?.queue.onSubmittedWorkDone()` at the end of frame-burst tests, and defer `onSubmittedWorkDone()`/`mapAsync()` via `queueMicrotask()` when triggered inside `encode()` so `queue.submit()` has already run. |

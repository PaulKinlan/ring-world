# Session log: TreesPass Metal 3 audit, indexed impostor quads (#736)

- **Date:** 2026-12-09
- **Agent:** `[antigravity opus-5.5-high]` (`render-terrain`; switched from `gemini-flash-next` at 19% quota mid-task)
- **Branch:** `antigravity/perf-736-trees-metal3` (from `origin/main@0ddce121`, which includes `#2056`)
- **Issue:** `Refs #736`

## What changed

Owned files only (`packages/render/src/trees/`). No edits to `pass.browser.test.ts`,
`vegetation-look/`, `packages/render/src/index.ts`, `packages/core` or `pnpm-lock.yaml`.

- `impostor-draw.wgsl`: the billboard corner table is now 4 corners
  (`(-1,-1), (1,-1), (1,1), (-1,1)`) instead of a 6-vertex triangle list. Triangles (0,1,2) and
  (0,2,3) are exactly the old two triangles in the old order, with the same first (provoking)
  vertex, so every vertex value and every rasterised triangle is unchanged.
- `pass.ts`: creates a 12-byte uint16 index buffer `[0, 1, 2, 0, 2, 3]` (destroyed in
  `destroy()`), binds it before the impostor draws, and draws each variant with
  `drawIndexedIndirect` from a new 5 x u32 `DrawIndexedIndirectArgs` block at byte 6144
  (stride 20). `INDIRECT_ARGS_BYTES` grows from 6144 to 7424.
- `cull.wgsl` (`csPrefixSum`): still writes the tested 4 x u32 `DrawIndirectArgs` block at u32
  offset 1280 (vertex count 6), and also writes the indexed block at u32 offset 1536
  (`indexCount = 6`, `instanceCount = grantedImp`, `firstIndex = baseVertex = firstInstance = 0`).
  The new writes are guarded by `arrayLength(&indirectArgs)`, so the smaller buffers the browser
  tests bind are never written out of range.
- `lifecycle.test.ts`: new test that checks the 4-corner WGSL, the guarded indexed block in the
  cull shader, the `[0,1,2,0,2,3]` index upload, and that a frame with a ready impostor variant
  draws only `drawIndexedIndirect` at `6144 + 20 * v` with a `uint16` index buffer and no
  `drawIndirect`.

Why it helps: the impostor vertex shader is heavy (cylinder trig, `atan2`/`asin` tile
selection, quad fit, shared wind) and almost all of it is per instance. With an index buffer the
GPU reuses the two shared corners, so it runs 4 times per billboard instead of 6, in both the
prepass (`vsPrepass`, which also evaluates previous-frame wind) and the colour pass.

## Measurements (Apple GPU, adapter `metal-3`, headless Chromium WebGPU, `0` validation errors)

Scene: `TreePass` at `high`, 108 synthetic `redwold` tiles (12 x 9 around the camera), 6 mesh
variants across 3 species, wind on (`frame.wind = [6, 3, 0.7, t]`), real `ShadowsPass` with a
fixed sun. Probe state at capture: 101 visible tiles, 303 compute chunks, 6 impostor draws.

### Baseline breakdown on `origin/main` (`probe-trees-metal3.ts`, p50, `n = 24`)

| Sub-pass | 1080p | 1440p |
| --- | --- | --- |
| `ShadowsPass` total (tree cull `0.016` + tree depth `0.090` at 1440p) | `0.247 ms` | `0.266 ms` |
| `trees_cull` compute | `0.036 ms` | `0.031 ms` |
| `prepass_opaque` | `0.128 ms` | `0.156 ms` |
| `prepass_discard` (fade meshes + impostors) | `0.201 ms` | `0.182 ms` |
| `color_equal` | `0.341 ms` | `0.367 ms` |

This probe puts several timestamped passes in one submit, which can overlap on TBDR, so I use
it for the breakdown only, not as A/B evidence.

### X-ray findings at 1440p (what is and is not worth changing)

- Mesh colour fragment shading is about 30% of the mesh colour pass. Within it, `shadowAt`
  is about 12% and `shadeFoliage` about 3.5%. Both are shared includes outside this task.
- Impostor colour pass is vertex-bound: VS-only (degenerate clip) cost `0.052 ms` of `0.060 ms`.
  Wind is about 20% of that VS and the `atan2`/`asin` tile selection about 10%. These shares come
  from an empty-pass pairing that was noisy, so treat them as direction only. The indexed-quad
  X-ray below (one pass per submit) confirmed it: impostor colour `0.110 -> 0.081 ms` min (`-26%`).
- Impostor prepass cost is mostly raster, discard and MRT traffic, not fragment ALU
  (`fs_empty` `-5%`).
- Rejected, no measurable change: skipping `shadowAt` on bark facing away from the sun
  (exact, but `0.3887` vs `0.3884 ms`), and branching `shadeTreeVertexAlbedo` on `isLeaf`
  (`+0.1%`).
- Not possible without editing excluded files: moving per-instance wind into the cull compute
  would need either a wider `VisibleTree` (the browser test reads it with a 32-byte stride) or a
  new cull binding (the browser test builds its own 9-entry layout).

### A/B: base 6-vertex impostors vs indexed 4-corner quads (`verify-trees-metal3.ts`)

Same `TreePass` instance and the same captured frame. Base replays the `origin/main` impostor
path: the 6-corner shader drawn non-indexed from the 4 x u32 block, which `csPrefixSum` still
writes. Each pass is its own submit, configs alternate order every round, `n = 30` after 4 warm-up
rounds, and a duplicate base config is included as a noise control.

| Pass | Base (min / p50) | Base dup (min / p50) | Indexed (min / p50) | Change (min) |
| --- | --- | --- | --- | --- |
| 1440p prepass (opaque + fade + impostors, clears included) | `0.2311 / 0.2435` | `0.2307 / 0.2352` | `0.1863 / 0.1897` | **`-19.3%`** |
| 1440p colour (mesh + impostors) | `0.3276 / 0.3991` | `0.3217 / 0.4265` | `0.3076 / 0.3824` | `-4.4%..-6.1%` |
| 1080p prepass | `0.2198 / 0.2435` | `0.2192 / 0.2419` | `0.1602 / 0.1771` | **`-27.0%`** |
| 1080p colour | `0.2753 / 0.3042` | `0.2743 / 0.3036` | `0.2569 / 0.2617` | `-6.3%..-6.7%` |

Parity, base vs indexed, after a full prepass plus colour pass, compared byte by byte:

| Target | 1440p texels differing | 1080p texels differing |
| --- | --- | --- |
| colour `rgba16float` | `0 / 3,686,400` (`2,056,486` lit) | `0 / 2,073,600` (`1,156,759` lit) |
| depth `depth32float` | `0` | `0` |
| normal-roughness `rgba8unorm` | `0` | `0` |
| motion `rg16float` | `0` | `0` |

The output is bit-exact, as expected from identical vertices and triangles.

## Checks

- `pnpm --filter @arcward/render exec vitest --project chromium-isolated run src/trees/pass.browser.test.ts`
  on Metal 3: `10/10` PASS (`warm encode CPU max=0.100 ms`).
- `pnpm --filter @arcward/render exec vitest --project node run src/trees/`: `7/7` files,
  `45/45` tests PASS.
- Full off-GPU checks are listed in the PR summary.

## Also this session

- Fixed the `#2167` review nit (`inscriptions/pass.ts:202-204` comment contradicted
  `cullMode: 'back'`); pushed `b131e148` to `antigravity/perf-736-markings-inscriptions-terminator`.

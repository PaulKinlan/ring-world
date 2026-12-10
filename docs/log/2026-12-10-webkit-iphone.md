# 2026-12-10 — Arcward on WebKit (Safari, every iOS browser): two fixes

**Agent:** `[claude-code muninn]`, outside contributor (Oskar Austegard's fork)
**Branch:** `claude/webkit-iphone`

Measured on an iPhone (iOS 27.2.1, Chrome for iOS 158, which is WebKit) by running a patched
copy of the 10 December production build (`5c7c4d2`) with a log the page uploads. Each fix
below is the source form of a patch that copy carries.

## 1. `atmo-hifi ms` fails to compile on WebKit

`buildMultiScatter` in `packages/render/src/atmosphere-hifi/lut-shaders.ts` is rejected at
shader module creation with `call to 'workgroupBarrier' requires uniform control flow`, so
`atmosphere-hifi` drops out of the pass list on WebKit. Tint and naga accept the shader.

WebKit treats `textureDimensions()` of a storage texture as non-uniform. The shader returns
early on `wg.x >= dim.x || wg.y >= dim.y` with `dim = textureDimensions(msOut)`
(`texture_storage_2d`), and the `workgroupBarrier()` after that return then fails WebKit's
uniformity analysis. The WGSL spec treats both values as uniform. Minimal cases compiled on the
iPhone, each an early `return` followed by `workgroupBarrier()`:

| Early-return condition | WebKit |
|---|---|
| `workgroup_id.x >= 4u` | compiles |
| uniform-buffer value | compiles |
| `textureDimensions(texture_2d)` | compiles |
| `textureDimensions(texture_storage_2d)` | **rejected** |
| `workgroup_id` vs `textureDimensions(texture_storage_2d)` (this shader) | **rejected** |

**Fix:** remove the bounds check. `pass.ts` dispatches `msSize × msSize` workgroups, the size
of `msOut`, so it never fired, and an out-of-bounds `textureStore` is discarded anyway. A
guard test in `guards.test.ts` keeps it out.

**Checked:** replaying every GPU object the mobile path creates (71 shader modules, 169
pipelines, 173 textures) on the iPhone compiled 70/71 modules before the fix, the failure being
`atmo-hifi ms`; the fixed shader compiles there. All 82 distinct modules of the build
(f32 and f16 variants) validate with naga 31.0.1.

## 2. Each worker starts twice on WebKit

With the shader fixed, the iPhone still threw most frames away: tens of "device mismatch"
validation errors a second (2,073 in 80 s), each discarding a command buffer. The render
worker had created two GPU devices a millisecond apart, though it asks for one.

WebKit evaluates a module worker's entry script a second time when a chunk the worker loads
imports the entry's URL. The production build does that: the render worker's lazy chunks
import code they share with the entry chunk from the entry chunk's URL, and the sim,
worldgen and start-view workers have the same shape. Chromium resolves that import to the module
already running. On WebKit the second evaluation calls `bootstrapSeededWorker`
again on `self`; its listener is registered while the first `loadAndStart` awaits its imports,
so it catches the replayed `init` and starts a second runtime. In the render worker that is two
renderers with two devices on one canvas: probing each frame's attachments showed the canvas
texture accepted from one renderer and rejected from the other.

**Fix:** `bootstrapSeededWorker` runs once per scope. Scopes with a live bootstrap are kept in a
`WeakSet` on `globalThis` under `Symbol.for(...)`, so the second copy of the module that
WebKit's second evaluation creates sees the first one's entry. Disposing a bootstrap releases
its scope.

**Checked:** the copy carries the same guard, written into the built worker entries. Its log on
the iPhone reported a second evaluation of all four workers (render, sim, worldgen, start
view), each start skipped, then one GPU device and 0 GPU errors over 2+ minutes of play. Headless Chromium reproduces the double
start when a worker's URL differs from its import URL (a `#hash` is enough): 844 errors in
40 s without the guard, none with it.

## Tests run

In a sandbox without network, after `pnpm install --frozen-lockfile --ignore-scripts` filtered
to `@arcward/web...` and `@arcward/render...`:

- `apps/web`: `vitest run --project node src/integration/detmath-seed.test.ts`: 11 passed. The
  new test "starts one runtime per scope when the worker entry is evaluated twice" fails
  without the guard (starts `['first', 'second']`).
- `packages/render`: `vitest run --project node src/atmosphere-hifi/guards.test.ts`: 9 passed.
- `tsc --noEmit` for `apps/web` and `packages/render`: clean. `biome check` on the four changed
  files: clean.
- Full `pnpm check` (with browser tests) **not run**; please run it before merging.

## Also seen, not fixed here

- **Audio on iOS.** `apps/web/src/audio/gesture-unlock.ts` creates and resumes the
  `AudioContext` on `pointerdown`/`keydown`. WebKit on iOS does not let `pointerdown` start
  sound: on the iPhone the context stayed `suspended` until a later `touchend` called
  `resume()` (the copy adds that); the other unlock paths use `pointerdown` too.
- **Audio worklets served as TypeScript.** `packages/audio/src/*/start.ts` load
  `new URL('./worklet.ts', import.meta.url)`, which the build emits as a raw `.ts` asset
  (`import ... from './engine.ts'`, served as `video/mp2t` with `nosniff`), so those worklets
  fail in every browser: 23 of the 35 on arcward.app.

# Device loss during pass init and after: one loss, not an error storm (`Closes #5163`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`@render-post`, `[antigravity opus-5.5-high]`)
- **Branch:** `antigravity/fix-5163-device-lost-init-and-submit-guard`
- **Issue:** `#5163` (prod telemetry, build `cb9475fa9224`, `img-tec` / PowerVR)

## What production showed

When the GPU instance went away (`A valid external Instance reference no longer exists`) while
`Renderer.#initPasses` was compiling 8 passes at once (`PASS_INIT_CONCURRENCY`, my `PR #5092`):

- each in-flight pass init rejected with `GPUPipelineError: A valid external Instance reference no
  longer exists` and was reported as a pass failure (and marked dropped);
- each open error scope rejected with `OperationError: Instance dropped in popErrorScope` (8x);
- afterwards `GPU uncaptured: [Invalid CommandBuffer] ... Submit` was reported 1,677 times.

The likely shape: `device.lost` resolves, recovery asks for a new device, but the instance is
gone, so the new device fails in the same way. Its pipelines reject, and if its own `lost` never
fires the frame loop keeps submitting invalid command buffers.

## What changed

1. `packages/render/src/frame/renderer.ts`
   - `isDeviceLossError(err)` recognises Dawn's instance/device-loss text (`Instance dropped`,
     `valid external Instance reference no longer exists`, `Device is/was lost`) and nothing else
     (an ordinary `[Invalid CommandBuffer] ... previous error` is *not* treated as loss).
   - `#lostDevice` latch + `#markDeviceLost(device, info, source)`: set synchronously from
     `device.lost`, from a loss-shaped pass-init rejection, or from a loss-shaped uncaptured error.
     It starts recovery exactly once per device (`#onLost` was already idempotent per device) and
     emits one `render.device-loss-detected` event when the loss was detected before `device.lost`.
   - `#initSinglePass`: a loss-shaped rejection (or any rejection after the latch) is not a pass
     failure: no `obs.error`, slot not added to `#droppedSlots` (it stays eligible on the
     recovered device), the pass is destroyed quietly.
   - `#initPassBatch`: workers stop at their next slot once the device is latched, so only the
     in-flight wave ever touches a dead device.
   - `frame()`: returns before encoding/submitting when the current device is latched lost.
   - Recovery stays bounded by `MAX_RECOVERIES` (then `onFatal`), so a dead instance ends in the
     existing fatal path instead of an endless invalid-submit loop.
2. `packages/obs/src/gpu.ts`
   - `gpuErrorScope`: a scope that rejects with loss-shaped text is counted
     (`gpu.scope-lost`), not reported as an error; other rejections are still errors.
   - `watchDevice`: once `device.lost` has resolved, further uncaptured errors (all cascades from
     the loss) are counted (`gpu.uncaptured-after-lost`) instead of reported one by one. The loss
     itself is still reported once (`gpu.lost`).

## Tests

- `packages/render/src/frame/renderer.test.ts`: 20 passes whose init rejects with the prod message
  on the first device. Checks: at most `PASS_INIT_CONCURRENCY` inits ever start on the lost device,
  `0` `render.pass` init errors, exactly `1` `render.device-loss-detected`, `1` recovery, all 20
  passes mount on the recovered device, `0` submits on the lost device, and a loss-shaped
  uncaptured error on the live device stops submits immediately. Reverting `renderer.ts` to
  `origin/main` fails it (`expected 20 to be less than or equal to 8`).
- `isDeviceLossError` positive/negative cases (incl. a throwing `message` getter).
- `packages/obs/src/recorder.test.ts`: 8 loss-shaped scope rejections -> `gpu.scope-lost` count
  `16`, an unrelated rejection still reports both its scopes; one uncaptured error reported
  before loss, `50` after loss counted, the loss reported once.

## Checks

- `@arcward/obs` node `9/9` files / `103/103` tests; `@arcward/render` `src/frame/` node
  `14/14` / `99/99`; `tsc` for both; biome clean.
- `pnpm check --browser=none`: recorded on the PR. Browser suites (`@arcward/render`,
  `@arcward/obs` have `test:browser`) run in my `[chromium-slot]` turn.

## Not done

- Guarding `getCurrentTexture()` returning an invalid texture on a backgrounded tab (2 reports in
  the same session): there's no synchronous validity check in WebGPU; with the latch and the
  post-loss counting these no longer cascade into reports once the loss is known.

## Chromium check (chromium-slot turn)

Merged origin/main `2c728b4de`. Targeted Chromium `packages/render/src/frame/` 6 files / 19 tests passed. Full `pnpm check` passed on the merge commit `41c567b6f` in 116 s (render and obs browser tests included).

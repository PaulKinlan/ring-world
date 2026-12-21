# Sidekick preview device-loss diagnosis & post-fatal render worker teardown (#7221)

[antigravity] Investigated `#7221` (reported on `?flags=sidekick` and also reproduced without
the sidekick flag on `#7226` and `#7284`), fixed a real post-`start()` fatal teardown leak in
`startRenderWorker`, and clarified preview launch guidance in `docs/ops/audits.md`.

## Root cause analysis

1. **Why four device losses stopped the preview before `dialog.aw-sidekick` mounted:**
   - All three reports in `#7221` launched headless Chromium with `--enable-unsafe-webgpu --use-angle=swiftshader`
     (instead of `headlessGpuArgs()` / `webgpuLaunchOptions()`). On Linux without `/dev/dri`,
     that launch combination fails Chromium's `WebGPUSwapBufferProvider` `SharedImageBackingFactory`
     allocation on every canvas presentation (previously diagnosed in `#5604`, `#6118`, `#6541`,
     and `#6659`), exhausting `Renderer`'s `MAX_RECOVERIES = 3` limit on the fourth loss.
   - `apps/web/src/skeleton/boot-gate.ts` (`#6695`) intentionally gates post-first-paint world
     flags — including `sidekick` — behind `app.firstFrame` and short-circuits them immediately
     on `render.fatal`. Because the fourth device loss stopped rendering before `firstFrame`,
     `dialog.aw-sidekick` never mounted by design.
   - Verification against the reported preview URL
     `https://07d1646b-arcward.kinlan-test.workers.dev/?flags=sidekick&telemetry=off` in
     Playwright Chromium 1255 (macOS ARM64, 1280×720):
     - With `channel: 'chromium'` + `headlessGpuArgs()` (matching `@arcward/testkit`'s
       `webgpuLaunchOptions()`): booted cleanly, `bootHidden: true`, zero errors, and mounted
       `dialog.aw-sidekick` (`sidekickDialog: true`, `sidekickAny: 6`).
     - Without `channel: 'chromium'` (Playwright's default `chromium_headless_shell` on macOS):
       reproduced WebGPU device loss (`A valid external Instance reference no longer exists.` →
       `graphics adapter unavailable`) and suppressed `dialog.aw-sidekick` as expected after
       `render.fatal`.
2. **Real runtime bug found in the post-`start()` `onFatal` path (`packages/render/src/worker.ts`):**
   - Startup `init()` failures (`#926`) destroyed the renderer, closed `snapshotPort`, detached
     the worker `message` listener, and stopped the worker cleanly.
   - By contrast, when `Renderer` fired `onFatal` *after* `start()` succeeded (for example,
     after four device losses exhausted `MAX_RECOVERIES`), `startRenderWorker` only posted
     `{ type: 'fatal', reason }` and left the 60 Hz `requestAnimationFrame` loop spinning on a
     GPU-less renderer, left the worker `message` listener attached, left `snapshotPort` open,
     left `activeResolve` and `sidekickCapture` wired, and left `renderer` un-destroyed.

## Changes

- **`packages/render/src/worker.ts`**:
  - Unified fatal worker teardown into an idempotent `failWorker(reason, target, err?)` shared by
    both startup `init()` failures and post-`start()` `Renderer` `onFatal` callbacks.
  - On post-`start()` `onFatal`, cancels any scheduled rAF/timer callback, sets `failed = true`
    and `running = false`, detaches `message` listener and `ResolvePass` pacing callback, resets
    sidekick capture state, closes `snapshotPort` / stops view listener, destroys the renderer,
    clears `renderer`, rejects any pending early `captureFrame` messages, and posts `fatal` once.
  - Guarded `tick()` and `init()`'s early-drain / initial `scheduleFrame(tick)` checks on `!failed`.
  - Extracted pure pass-wiring helpers (`wireTerrainGroundSamplers`, `wireResolveTierTelemetry`,
    `baseGpuBudgetForQuality`, `wireResolvePacing`, `ResolvePacingTarget`) to
    `packages/render/src/frame/worker-wiring.ts` (re-exported from `worker.ts`) to keep
    `packages/render/src/worker.ts` well below its 755-LOC ratchet ceiling (now 667 LOC).
- **`packages/render/src/worker.test.ts`**:
  - Added end-to-end regression test exercising four consecutive GPU device losses through
    `startRenderWorker` + `Renderer`, verifying single `fatal` message, rAF cancellation,
    listener detachment, `snapshotPort` closure, renderer destruction, ignored post-fatal
    messages, and clean subsequent `stop()`.
- **`docs/ops/audits.md`**:
  - Clarified `webgpuLaunchOptions()` / `channel: 'chromium'` on macOS and documented that
    post-first-paint panels (`dialog.aw-sidekick`) are intentionally gated off on `render.fatal`.

## Verification

- `pnpm --filter @arcward/render exec vitest run --project node src/worker.test.ts src/frame/renderer.test.ts`
- Full `CI=true pnpm check` on the PR head commit (recorded on the PR).

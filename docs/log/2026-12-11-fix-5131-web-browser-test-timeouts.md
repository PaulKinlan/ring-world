# 2026-12-11 — `apps/web` browser tests time out at random in the full check (#5131)

- **Tool / model:** Antigravity (`worldgen-terrain`, Claude Opus 5.5 High)
- **Issue:** `#5131` (`found`, size M). Branch `antigravity/fix-5131-web-browser-test-timeouts`.
- **Kept clear of:** `PR #5166` (`dev/serve.test.ts`, `starship-hangar.browser.test.ts`).

## Cause

In a cloud container (Linux, no GPU) Chromium falls back to SwiftShader software WebGPU, which
already uses every core. `@arcward/testkit` runs four Chromium tabs per package locally (`CI` unset),
so four whole-skeleton boots (sim worker + render worker + overlay) compete for the CPU and a
different handful of tests time out on each full run, while each passes alone. `packages/render`
hit the same thing and fixed it with a host check in `#5060`; `apps/web` had no such check.

## What changed

1. **`apps/web/dev/browser-parallelism.ts`** (new): `resolveWebBrowserParallelism` mirrors
   `packages/render/src/testing/browser-host.ts` (`#5060`):
   - full parallelism (testkit default, 4) on macOS and on Linux hosts with a real GPU
     (`/dev/nvidiactl`, or a `/dev/dri/renderD*` node with a non-virtio PCI vendor);
   - one serial worker (`maxWorkers: 1`, `fileParallelism: false`) on headless Linux with no GPU,
     software Vulkan ICDs (`lvp`/`lavapipe`/`llvmpipe`/`swiftshader`), `LIBGL_ALWAYS_SOFTWARE`,
     `ARCWARD_WEBGPU_SOFTWARE=1` or `CI`;
   - `ARCWARD_WEB_BROWSER_WORKERS=<n>` overrides either way.
   - `throttleBrowserProjects` applies it to the Chromium project(s) only.
2. **`apps/web/vitest.config.ts`** and **`apps/web/vitest.copy.config.ts`**: both Chromium projects
   go through `throttleBrowserProjects`. Resolved on this Mac: unchanged (`chromium-isolated` and
   `chromium` both `maxWorkers: 4`, `fileParallelism: true`); with `ARCWARD_WEBGPU_SOFTWARE=1`:
   `maxWorkers: 1`, `fileParallelism: false`.
3. **`src/skeleton/walk-mechanics.browser.test.ts`**: the first-live-view wait was a silent 10 s
   loop that fell through to a bare `spec missing`; it is now 30 s with a clear message, and the
   test limit is 60 s (was 30 s) since it boots the whole skeleton.
4. **`src/field-guide/field-guide.browser.test.ts`**: the copy-field-note `vi.waitFor` used the
   1 s default; now 5 s, matching the dialog-close wait in the same test.
5. **`dev/browser-parallelism.test.ts`** (new, Node): host matrix, env override, GPU detection
   (nvidia, PCI render node, virtio, unreadable `/dev/dri`) and project mapping. `5/5`.

`src/mobile/integration.browser.test.ts` ("a laptop is unchanged") already has a 90 s limit and
20 s per-step waits; the throttle removes the contention that pushed it over, so it is unchanged.

## Not done / follow-up

The host check now exists twice (`packages/render` and `apps/web`). Moving it into
`@arcward/testkit` so every package gets it is a separate change outside this issue's files;
filed as https://github.com/PaulKinlan/ring-world/issues/5172.

## Checks

Recorded in the pull request and below once run.

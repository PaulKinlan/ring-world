# 2026-12-11: no-WebGPU-adapter troubleshooting warning (#4834)

Tool: Claude Code (Fable 5.2), thread "Fix the playtest feedback issues".

## What changed

When the browser has WebGPU but the render worker cannot get an adapter or a device, the page
used to show a red banner, "The renderer stopped: no WebGPU adapter", over a black screen.
Paul (2026-12-11): a warning that says how to fix it is enough; no code workaround.

- `apps/web/src/gpu-help/text.ts`: sorts the render worker's `fatal` reason into `no-adapter`,
  `device-create`, `device-lost` or `other`, reads the platform from the user agent, and holds
  the words. Only reasons we recognise count as adapter or device trouble, so a bug of ours
  still shows the plain error.
- `apps/web/src/gpu-help/panel.ts`: a calm centred panel, "Your browser can't use the graphics
  card right now", with four steps for everyone, a note for the platform (Linux gets the
  tester's Intel-pinning Flatpak command with a Copy button; Windows gets the per-app GPU
  setting), links to the full guide and the WebGPU test triangle, Try again, and Copy details. It is a manual popover (top layer), so it sits above the HUD with no z-index
  (the error and the user agent only). Loaded on demand, so it costs nothing on a normal start.
- `apps/web/public/help/webgpu.html`: the full guide, a static page at `/help/webgpu.html`.
- `apps/web/src/app.ts`: the `fatal` handler shows the panel for `no-adapter` and
  `device-create`; everything else keeps the red message. `render.fatal` now carries a
  `category` field, so the admin data can be broken down by cause.
- Phones are unchanged: `mobile/quality/unsupported.ts` already shows its own full-screen
  message there, and the panel stays out of its way.

## Checked

- `pnpm vitest run src/gpu-help` in `apps/web`: 9 tests pass (node text tests, and a browser
  test that boots the app with a render worker reporting `no WebGPU adapter`).
- Headless Chromium here has no adapter, so `pnpm dev` reproduces the real case: the panel
  appears at 1440x900 and at 844x390 (it scrolls inside itself on the short screen), and
  `/help/webgpu.html` is served.
- Linux facts checked on 2026-12-11 against the gpuweb implementation-status wiki: Chrome has
  WebGPU on by default for Intel Gen12+ (Chrome 144) and NVIDIA on Wayland (Chrome 147); other
  Linux hardware is behind `chrome://flags/#enable-unsafe-webgpu` plus Vulkan.

## Left out

- The issue suggested drawing the non-WebGPU preview behind the panel. Not done: the preview
  is a full-screen surface with its own controls, and it would compete with the instructions.
- An admin dashboard chart for the new `category` field (`apps/collector`, another owner). The
  field is in the event, so it can be queried now.
- The words for the pinning command come from one tester's machine. They are presented as
  "this fixed it for another player", not as a guaranteed fix.

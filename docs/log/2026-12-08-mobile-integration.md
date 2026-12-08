# 2026-12-08 mobile-integration (#476)

Tool: Claude Code, Opus 5.5 (project thread "Turn on mobile controls by default").

## What I did

- `apps/web/src/skeleton/wire.ts`: `input-touch-and-drag-look` and `ui-mobile-layout` are
  in `SKELETON_DEFAULT_FLAGS` (the task file says `skeleton/flags.ts`, but the default list
  lives in `wire.ts`; only the list changed). `?flags=no-<flag>` turns each off.
- Checked the "laptops unchanged" claim in code before trusting it: the input flag's
  `configure` sets the default bindings and `dragLook: {}` (both the input defaults
  already) and `touch: {}`, whose handlers return early for any pointer that is not
  `touch`; the touch panel shows only on `(pointer: coarse)` or after a first touch; the
  phone layout needs a coarse pointer and a short side under 500 px. So nothing needed
  gating. One real change: a laptop with a touch screen now gets touch controls when
  touched (it already got the drag-look). Left as is: it is what a touch screen should do.
- `apps/web/src/mobile/shell.ts`: with the phone layout on, the full-screen return button moved from the middle of
  the right edge (inside the right thumb zone at 844x390) to the top left corner, clear of
  the Menu button at the top right. Outside the task's `owns`, but the task asks for it.
- `apps/web/src/mobile/integration.browser.test.ts` (new): the real page with no flags.
  Phone: Chrome DevTools Protocol device emulation (844x390, dpr 3, mobile, touch, so
  `(pointer: coarse)` is the browser's own); tap to start shows and goes; a left thumb drag
  walks (>0.5 m), a right thumb drag turns the view; Menu opens the sheet, Close shuts it
  and a drag walks again; the full-screen button and every panel stay out of both thumb
  zones. Laptop (1280x720, mouse): overlay panel boxes, the phone layout and start step
  absent, first frame drawn and canvas box, all equal to the same page with
  `?flags=no-input-touch-and-drag-look,no-ui-mobile-layout` (main before this task).
  Watched the phone test fail on main first (flags missing), then on the button position.
- `apps/web/src/skeleton/skeleton.browser.test.ts`: the plumbing list switches the two new
  page defaults off, as it already did for mobile-shell, so `sk.flags` stays the link's.
- `docs/design/26-input-and-devices.md`: one paragraph saying the slice is now default.
- `demos/mobile-first-slice/`: README (link, what works, what not yet, phone report),
  screenshots from the preview build in an emulated phone, and the capture script.

## What I learned

- DevTools `Input.dispatchTouchEvent` waits for a compositor frame per event. With
  software WebGPU drawing the full default page (terrain and atmosphere) that was 1 to 7 s
  per event and growing, so the first version of the test took 118 s and under the
  parallel `pnpm check` a tap could be lost. The test now emulates the device through
  DevTools but sends touch pointer events itself (5 s for the phone test; input and the
  overlay see the same pointer events).
- Under `pnpm check` (many browsers at once) the software GPU device is lost during the
  phone test every time, and mobile-quality-tier then shows its full-screen "graphics
  stopped working" message, as designed. The test sets that screen aside with a warning,
  because it checks controls, not the picture; sim and input run without the GPU. On its
  own (`pnpm --filter @arcward/web test`) the device is not lost.

## Measurements

- `pnpm check`: passed twice in a row (web: 160 + 53 tests).
- Phone test alone: about 5 s; laptop test about 6 s.
- No change to `ui.update` or first-view budgets expected: no code on the frame path
  changed on laptops (same flags' work, which acts only on touch); not re-benched.

## Left for later

- A real-phone check by Paul (asked on the pull request).

## After review

- Copilot: without the phone layout (tablets, `?flags=no-ui-mobile-layout`) the Ring panel
  sits at the top left, so the button now moves there only under `.aw-ui.aw-phone`
  (`body:has(...)` in the shell's CSS) and keeps the middle of the right edge otherwise.
- Copilot: the laptop test now probes WebGPU presentation first and requires a first frame
  where the browser can present (it says so when it cannot).

# Mobile first slice

**Question:** can a player on a powerful Android phone open https://arcward.app and get
around the ring with their thumbs, with no `?flags=` in the link?

**Answer (2026-12-08, emulated phone):** yes. Task `mobile-integration` (#476) made the
touch controls and the phone layout defaults; they only act on a touch screen, so laptops
are unchanged. A real-phone check from Paul is still to come (see "Send a phone report").

## Open it

On your phone, in Chrome on Android: **https://arcward.app**

1. A **Tap to start** button shows over the world. Tap it: the page goes full screen,
   locks to landscape and keeps the screen awake (each one the browser allows).
2. **Left thumb** anywhere on the left half: a floating stick. Push up to walk forward.
3. **Right thumb** anywhere on the right half: drag to look around.
4. **Buttons** at the bottom right: Jump (Up when flying), Fly, Down (when flying) and
   Survey.
5. **Menu** at the top right: ring, time, walk or fly, share, quality and the privacy
   notice, in one sheet. Close it (or use the back gesture) to play again.
6. If you leave full screen (Android's back gesture does), a small **full-screen button**
   shows at the top left. Tap it to go back.

Hold the phone upright and a small hint asks you to turn it sideways; the game keeps
running behind it.

To switch a part off, add it to the link, for example
`https://arcward.app/?flags=no-input-touch-and-drag-look` or `?flags=no-ui-mobile-layout`
(`no-mobile-shell` for the start tap and full screen).

## What works

- Walking, looking, jumping, flying (up and down), survey, all by touch.
- The phone layout: the Ring, Time and Mode panels fold behind Menu, the survey readout
  sits at the top centre, hints at the bottom centre, so both thumb zones (the lower 60%
  of each side third) hold only the touch controls.
- Phone quality: phones start at the low quality tier and the resolution follows the
  frame rate (task mobile-quality-tier).

## What does not yet

- No sound by default, so the start tap does not start audio.
- iPhone and iPad: WebGPU depends on the iOS version; not checked. Browsers without WebGPU
  (or unrecoverable GPU device loss) show `#quality-unsupported`
  (`apps/web/src/mobile/quality/unsupported.ts`).
- No gyro look, haptics or a settings screen (out of scope for this slice).
- Tablets (short side 500 px or more) get the touch controls but keep the laptop panels.

## Send a phone report

Open **https://arcward.app/bench/phone/** on the phone and tap Start. It runs a short
scripted walk and sends the frame rate and quality to the telemetry; agents read it with
`pnpm logs phone-report <run-id> --remote`. Paul's first run (before this task) was
116.5 fps on a 120 Hz screen, run id `dfa5tm`.

## Screenshots

Headless Chromium (software WebGPU), the pull request's preview build, emulating an
Android phone at 844x390, device pixel ratio 3, touch. Taken with `capture.cjs`
(`node demos/mobile-first-slice/capture.cjs <url> <out-dir>`).

| Step | Picture |
| --- | --- |
| Tap to start | ![Tap to start](screenshots/phone-1-tap-to-start.png) |
| Playing: Menu top right, buttons bottom right, hint bottom centre | ![Playing](screenshots/phone-2-playing.png) |
| Menu open | ![Menu](screenshots/phone-3-menu.png) |

The checks behind this are in `apps/web/src/mobile/integration.browser.test.ts`.

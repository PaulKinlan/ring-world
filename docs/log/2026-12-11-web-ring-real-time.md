# 2026-12-11 web-ring-real-time (#5070)

Claude Code (Fable 5.2), thread "Make rings keep real time". Design
`docs/design/61-ring-time.md` ("As built" added there), decision
`2026-12-11-ring-time-is-real-time`. Sim part: `docs/log/2026-12-11-sim-ring-real-time.md`.

## What was built

Flag `ring-real-time`, off by default (`apps/web/src/flags/web-ring-real-time.ts`).

- **Boot** (`apps/web/src/app.ts`, new option `AppOptions.ringRealTime`, set by the flag's
  `configure`): after `setRing` the page sends `setClockMode real`; it sends `setTime` only
  when the link carried a `t`, which the sim then holds as a preview. A ring swap no longer
  sends a time in this mode. With the option off the messages are exactly as before.
- **Addresses** (`apps/web/src/world.ts`, `addressFromView`): a view at ring now has no `t`;
  a preview keeps it. The address bar and the Share panel both go through this function.
- **The mark** (`apps/web/src/ring-real-time/boot.ts`): "Previewing another time" with one
  button, "Return to now", top centre under the compass, whenever the sim says `previewing`.
  The button runs the sky back to now over 1.4 s and sends `returnToNow`. It fires
  `arcward:ring-time` on `window` when a preview starts or ends.
- **Time panel** (`apps/web/src/ui/onboarding-boot.ts`): when a preview ends the speed shown
  goes back to x1, as the sim's has.
- **Upcoming** (`apps/web/src/upcoming/boot.ts`): in this mode events are searched from
  `ringTimeS(spec, Date.now())` at rate 1 instead of the clock on screen, so listed times
  hold across reloads, pauses and previews, and "when time runs again" cannot appear.
- **First arrival** (`apps/web/src/ring-real-time/arrival.ts`, used by
  `apps/web/src/first-light/boot.ts`): one record `arcward.arrived.v1` (registered in the
  save registry as `arrived`). First light's jump to the nearest spectacle happens only on
  the first arrival with no time in the link; it is an unmarked preview that eases to now
  when the first-light steps are done, or after 90 s. On later visits first light leaves
  the clock alone and drops its "Dawn in ~24 s" wording.

Files outside the task's `owns` (`apps/web/src/ring-real-time/**`), each a few lines and
each named in the task's "Consumes": `app.ts`, `world.ts`, `ui/onboarding-boot.ts`,
`upcoming/boot.ts`, `first-light/boot.ts`, `save-registry/stores.ts`.

## Checked

Tests: `ring-real-time/arrival.test.ts` (8, Node) and `ring-real-time/boot.browser.test.ts`
(12, Chromium): option off sends `setRing` then `setTime` and nothing else; a bare link sends
`setClockMode real` and no time; a link with `t` sends both; the mark, the ease, the first
arrival; two loads a minute apart list the same real time for the next eclipse.

### The reload check, in the running page

`pnpm dev`, headless Chromium (software GPU, so the canvas is black in the pictures),
`/r/amber-hollow?class=small&q=low&flags=ring-real-time,ring-alerts`, 2026-12-11 20:17 UTC.
Times are the container's locale.

| Step | Ring time now (s) | Time on show (s) | Preview | Mark | `t` in address | Upcoming |
| --- | --- | --- | --- | --- | --- | --- |
| First arrival ever | 29,796,261.7 | 29,799,611.5 (first light) | yes | hidden (arrival) | | |
| Second load, 20 s later | 29,796,282.4 | 29,796,282.4 | no | hidden | none | Archlight now, until 09:13 PM; First light in 56 min, 09:13 PM |
| Reload 106 s later | 29,796,388.4 | 29,796,388.4 | no | hidden | none | Archlight now, until 09:13 PM; First light in 54 min, 09:13 PM |
| Link with `t=0.25` | 29,796,414.1 | 29,799,647.4 | yes | shown | `t=0.251` | |
| After "Return to now" | 29,796,427.6 | 29,796,427.6 | no | hidden | none | |
| Flag off | | 4,559.6 | | not mounted | `t=0.381` | |

Ring time advanced by 106.0 s across a reload 106.7 s of wall clock apart, and the first
light time did not move. No page errors in any step.

![At now, with Upcoming](ui/2026-12-11-web-ring-real-time/at-now-with-upcoming.png)
![After a reload](ui/2026-12-11-web-ring-real-time/after-reload-a-minute-later.png)
![A link with a time is a preview](ui/2026-12-11-web-ring-real-time/previewing-link-time.png)
![After Return to now](ui/2026-12-11-web-ring-real-time/after-return-to-now.png)

## Not done, and why

- Not looked at on a real GPU: the headless container draws a black canvas, so the sky
  running back to now, and anything in a shader that might mind a clock near 3e7 s (wind
  time is a float32), has not been seen. Paul's try on the preview is the check.
- The first arrival's preview is unmarked for up to 90 s even if the player moves the Time
  panel in that time.
- Photo mode and vista hunts still read the time on show (vista hunts already refuses a
  moved clock). First lap times and signal fires are handed the time on show by their own
  boot files. Listed on #5080.
- Default-on: a one-line follow-up (`defaultEnabled: true`) after Paul has tried it.

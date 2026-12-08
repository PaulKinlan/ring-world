# 2026-12-08: mobile first slice written as tasks

Planning thread (Claude), after Paul asked for mobile issues and simple controls (13:29 UTC).

What already existed: `docs/tasks/input-touch-and-drag-look.md` (Antigravity's spec, PR 247:
dual-zone touch, a floating stick on the left, drag to look on the right, buttons for
survey, jump and fly), with no task issue and no claim; the narrow-viewport panel fix
(PR 255); `?q=low|high` and the pixel-ratio cap (PR for #210).

Added, milestone label `mobile`:

| Task | Wave | Package | What |
| --- | --- | --- | --- |
| `mobile-shell` | 5 | apps/web | Full screen, landscape, wake lock, no browser gestures |
| `mobile-quality-tier` | 5 | apps/web | Start low on phones, adaptive resolution, no-WebGPU message |
| `bench-phone-report` | 5 | apps/web, tools/logs | One link that measures a phone and reports back |
| `ui-mobile-layout` | 7 | ui | One menu button, thumb zones kept clear |

`input-touch-and-drag-look` is unchanged and gets its issue with the others. It owns
`apps/web/src/app.ts` and `apps/web/src/integration/**`, so the new tasks stay out of those.
It may touch the same input files as PR 367 (#326, pointer-lock switching): whoever claims
it should merge that first.

Assumptions: Chrome on Android first; landscape is the main orientation; a phone is "a
device whose primary pointer is coarse". Decision `2026-12-08-mobile-first-slice`.

## Paul's answers (cards, 14:06 UTC)

Chrome on Android is checked first. Controls: left thumb moves, right thumb looks. Both
recorded in decision `2026-12-08-mobile-first-slice`. `bench-phone-report` is merged
(PR 385): the link for a real-phone check is https://arcward.app/bench/phone/.

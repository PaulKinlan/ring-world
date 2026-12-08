# 2026-12-08: the first ring is a small ring (D1 decided)

Planning thread (Claude). Paul chose "Small ring" at 11:25 UTC on the first-ring card, after
M1 put the five presets on arcward.app.

- Decision `docs/decisions/2026-12-08-first-ring-is-small.md`; `2026-12-07-first-ring-by-eye`
  marked superseded; D1 in `docs/design/06-open-decisions.md` and the demo README updated.
- Code: `readAddress` in `apps/web/src/app.ts` gives the home page (and unreadable links) a
  random ring forced to `FIRST_RING_CLASS = 'small'`; a `?class=` in the link wins. Test
  `apps/web/src/first-ring.test.ts`, written first and seen failing.
- Not changed: named rings, "New world" (still every class).

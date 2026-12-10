# Lighter graphics are offered, not imposed, when the frame rate stays low

- Status: superseded in part by `2026-12-10-four-tier-quality-and-smart-default` (Paul, card, 2026-12-10 22:59 UTC)
- Date: 2026-12-10
- Decided by: Claude Code (Fable 5.2), task lighter-graphics-offer (#4569); for Paul to accept

## Context

Paul's friend found arcward.app sluggish on an M1 MacBook. Paul asked (2026-12-10) for the
slowness to be detected and the lower graphics version to be offered. The page had no way
to notice: a fine-pointer device always starts on `high`, dynamic resolution stops at the
hero tier's floor (0.75 of the output per axis), and the resolution governor of
`mobile-quality-tier` runs on phones only.

## Decision

1. **Offer, do not switch.** When the game is on `high` and slow, a small non-modal card
   offers lighter graphics. The player decides. Paul's words were "offer the lower graphics
   version"; an automatic switch would also change the picture without saying why.
2. **Slow means under 45 frames a second for about 15 s.** A 5 s `render.interval` window
   is slow when its frame rate is under three quarters of the target (60 fps, or the
   display's rate if that is lower) and its 95th percentile interval is at least one and a
   half target intervals. Three slow windows in a row trigger. The first two windows after
   the start or a pause are not counted, and a window with fewer than 10 frames is a pause.
3. **A 120 Hz screen is held to 60 fps, not 120.** Running at 60 on a ProMotion display is
   not "slow" for this purpose.
4. **The answer is remembered in localStorage** (`arcward.lighter-graphics.v1`): "use
   lighter graphics" for good, so later visits start on `low` unless the link carries `?q=`;
   "keep current" for 30 days. A quality picked in Options is remembered the same way.
5. **An explicit link wins.** With `?q=`, `?scale=fixed` or `?bench=` in the link nothing is
   offered and nothing remembered is applied.

## Consequences

- A player on a machine the hero tier is too heavy for is told within about 25 s of the
  first frame, and one click fixes it for this visit and later ones.
- The thresholds are guesses until real numbers arrive: obs event `quality.offer` records
  how often the card is shown and what is chosen, with the frame rate and the backing size.
- It does not make `high` faster. The audit's other findings are separate issues (see
  `docs/log/2026-12-10-lighter-graphics-offer.md`).

## Superseded in part (2026-12-10 22:59 UTC)

Paul chose "Four levels, drop down automatically" on a card. Point 1 ("offer, do not
switch") no longer holds once the four-level ladder is the default: quality steps down by
itself when frames stay slow. The slow-frame detection (points 2 and 3), the rule that an
explicit link wins (point 5) and a quality the player picked in Options being remembered
still stand. The offer card remains only for players who have turned automatic stepping off
or picked a level themselves, if the four-tier work keeps such a setting.

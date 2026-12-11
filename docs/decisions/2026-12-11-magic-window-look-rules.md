# Magic window: what follows the phone, what Recentre does, and reduced motion

- Status: proposed
- Date: 2026-12-11
- Decided by: Claude Code (Fable 5.2) while building tasks `input-device-orientation` and
  `web-magic-window` (#4895, #4896); for Paul to accept or change

## Context

Design 43 (idea W2) says the view follows the phone, that heading is relative to the tap,
that drag adds on top and a Recentre button "resets it", and that it is off under reduced
motion "unless the player turns it on by hand". Building it needed four details the
design leaves open.

## Decision

1. **Heading is relative, pitch is absolute.** The view's heading at the tap is kept and
   only the phone's turn from then on is added. The pitch settles onto the phone's own
   tilt over about a second (a 300 ms time constant), so holding the phone level always
   shows the horizon, wherever the view pointed before.
2. **Recentre means "the way I am facing now is where I started".** It turns the view
   back to the heading it had at the tap and drops any pitch offset. That undoes compass
   drift and anything a drag added, in one tap.
3. **Reduced motion.** Nothing ever starts without a tap. With reduced motion on, a
   `?look=window` link does not show its invitation and nothing pulses; the ordinary
   button is still there, and tapping it is the player turning it on by hand.
4. **`InputHandle.addLook(dx, dy)`** is how a look source outside the input capture adds
   look movement, in the same pixels as the mouse.

## Consequences

- A drag while the window is on changes heading until Recentre; it does not last past it.
- A player who turns round physically and taps Recentre snaps back to the starting
  heading. If that feels wrong on a real phone, the other reading (Recentre only removes
  what drags added) is a small change in `createOrientationLook().recentre`.
- Other look sources (a future head tracker, a gyro pad) can use `addLook` too.

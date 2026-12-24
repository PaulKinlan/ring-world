# The ring of light is on for everyone

- Status: accepted
- Date: 2026-12-24
- Decided by: Paul; details proposed by [claude]

## Context

The ring of light (design 82) shipped on 2026-12-22 behind the flag `ring-pulse`, off until Paul had
tried it. Paul was asked whether it should be on for everyone, and to try it at night with Shift+O
and watch for stutter.

## Decision

Paul: "yes - make default".

## Details that can change without a new decision

- While it was opt-in, its button stood on the screen from the start until it was used. On by
  default that would be one more control on every first visit, so the button now appears only while
  the player looks up at the arch, and never again once they have sent the light.
- One record in this browser, `arcward.ring-pulse.v1`, remembers that.

## Consequences

The default-on ceiling goes from 75 to 76. The frame cost on a real graphics card is still not
measured by us: nothing is drawn while no light is out, and one draw call while it is.

# 2026-12-10: spin gravity in the sim

Tool: Claude (Sonnet 5.5), working with the fork owner.

Ports the rotating-frame spin simulation from an earlier experiment onto the current `@arcward/sim`: a live `world.spin` state, `activeSpinRing` (the ring with the live spin applied, cached per spin speed), the spin frame in the walking capsule and the craft, the flyer and transit, and `setSpin` handling in the worker. It consumes the additive spin contract in `@arcward/core` (the contract pull request) and drops the experiment's own enclosure model, which upstream does not have: cylinders are recognised by `ends === 'caps'`.

Conflicts with newer upstream code were merged by hand in the capsule step (jump velocity and step height parameters stay, a trailing optional `spin` frame is added), the player system, the craft system, transit state, the flyer and thermals.

Not checked here: a local `pnpm check` (no install this session). The ring picker controls and the web flag from the task spec are separate follow-up changes.

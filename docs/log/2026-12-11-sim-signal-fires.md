# 2026-12-11: sim-signal-fires (#4924)

Tool: Claude Code (Fable 5.2), thread "Build signal fires on the arch".

## What changed

Idea G2, design `docs/design/52-signal-fires-on-the-arch.md`, task
`docs/tasks/sim-signal-fires.md`. New folder `packages/sim/src/signal-fires`:

- `types.ts`: the fire record (place, author label, lit time, end time; no text field), the
  limits from design 52 and the flag name `signal-fires`.
- `log.ts`: `RingFireLog` for one ring with `lightFire(pos, nowS)`, `feedFire(id, nowS)`,
  `firesAlight(nowS)`, `firesNear(pos, radiusM, nowS)`, and the pure `isAlight(fire, tS)` and
  `fireTimeLeftS(fire, tS)`. Snapshot export and import for local saves.
- `packages/sim/src/index.ts`: one generated line (`gen-exports`).

It follows the cairns pattern: the page owns the log on the main thread and stores its
snapshot, so no sim worker message and no `packages/core` change was needed. There is no
`system.ts`: nothing runs per tick, with the flag on or off.

## Choices made (proposed decision `2026-12-11-signal-fires-burn-on-real-time`)

- Times are real seconds, not the game clock.
- One feeding adds 12 h; never more than 24 h left.
- Limits count fires that are alight: 3 per author, 50 m between fires. "None inside another
  player's building" belongs to the shared version (#4927) and is not here.

## Security (design 40)

`author` is a label the caller passes; in single-player it is always `local`. Nothing here
writes to a shared world. The shared version must take the author from the server-issued
identity (#4859), never from this field. A snapshot with any unknown field is refused, so a
save cannot carry text on a fire.

## Checked

- Tests first (watched them fail on the missing module), then built: 16 tests in
  `signal-fires.test.ts`. Alight for exactly the burn time; feeding caps at 24 h; fourth fire
  refused; 50 m spacing across the ring seam; replaying the same calls gives the same
  snapshot and ids; damaged snapshots refused whole.
- Budget (task: sim tick cost with 1,000 fires under 0.05 ms): per-tick cost is zero, as no
  system runs. The costliest query, `firesNear` over 1,000 alight fires, measured
  0.020 to 0.023 ms with `measureBudget` (normalised, runner factor 2.2 to 2.5, cloud
  container, Node).

## Left for later

- `render-signal-fires` (#4925) and `web-signal-fires` (#4926) use this next.
- `firesNear` is a linear scan. Fine for thousands; the shared version with tens of
  thousands of fires should bucket by tile.

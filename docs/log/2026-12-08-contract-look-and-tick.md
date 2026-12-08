# Contract: look convention, tick rate and tick time

Asked for by render-core (#24), affects sim-core (#26). Additive, so made mid-wave.

- `LOOK_RAD_PER_PX = 0.0025` and `LOOK_PITCH_LIMIT_RAD = pi/2 - 0.01`, with the signs
  written down: `yaw += dx * k` (pointer right turns toward +u), `pitch -= dy * k`.
  Render adds unconsumed look on top of sim's yaw and pitch, so both must agree.
- `SIM_TICK_HZ = 60`, `SIM_TICK_MS`.
- `ViewSnapshot.tickTimeMs` is now documented as epoch milliseconds
  (`performance.timeOrigin + performance.now()`), because each worker has its own time
  origin. The field, its offset and its type are unchanged; nothing merged had written it.

Not changed: `InputSnapshot.timeMs` stays main-thread `performance.now()`. No reader
compares it across threads today.

Also in this change, reported by sim-core: `normalisePos` returned `s` equal to one whole
tile (64) for a tiny negative `s` such as -1e-15, because `64 - 1e-15` rounds to 64.
It now returns `s = 0` in the same tile, so `s` is always in [0, 64). The test also found that a denormal negative `s` came back unchanged (its division underflows to -0); that returns `s = 0` too.

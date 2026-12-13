// Dependency-free fixed simulation tick constants (`TICK_HZ`, `TICK_S`), split out of
// `core/sim.ts` so light callers do not pull `core/path.ts` or `core/wasm` (#5751).
import { SIM_TICK_HZ } from '@arcward/core';

/** The fixed tick, from core (60 Hz). */
export const TICK_HZ = SIM_TICK_HZ;
export const TICK_S = 1 / TICK_HZ;

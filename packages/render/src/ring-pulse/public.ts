// Compact public re-export barrel for `@arcward/render` (`src/index.ts` stays <= 600 LOC).
export {
  RING_PULSE_MEET_AT,
  type RingPulseTiming,
  ringPulseSeenAt,
  ringPulseTiming,
} from './model.ts';
export { RING_PULSE_SHADER_WGSL, RingPulsePass } from './pass.ts';
export { RING_PULSE_FLAG, RING_PULSE_PASS_ORDER, type RingPulseInput } from './types.ts';

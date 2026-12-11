// Public exports for packages/sim/src/signal-fires (#4924).
export { fireTimeLeftS, isAlight, RingFireLog } from './log.ts';
export {
  FIRE_AUTHOR_LOCAL,
  FIRE_AUTHOR_MAX_LENGTH,
  FIRE_BURN_S,
  FIRE_FEED_S,
  FIRE_MAX_LEFT_S,
  FIRE_MIN_SPACING_M,
  FIRE_SNAPSHOT_VERSION,
  type FireOutcome,
  type FireRecord,
  type FireRejectReason,
  type FireRing,
  type FireSnapshot,
  MAX_FIRES_ALIGHT_PER_AUTHOR,
  MAX_FIRES_PER_RING,
  type NearFire,
  SIGNAL_FIRES_FLAG,
} from './types.ts';

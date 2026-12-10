// Wires the mobile quality tier into the real page (task mobile-quality-tier): the start
// quality, the resolution governor and the unsupported screen. Re-exports `configure.ts` and
// `apply-tier.ts` for existing callers/tests while `flags/mobile-quality-tier.ts` imports
// `configure.ts` synchronously and lazy-loads `apply-tier.ts` after boot (Refs #4765).
export {
  applyLowTierDesktopGovernor,
  applyTier,
  INTERVAL_WINDOW_MS,
  MIN_WINDOW_FRAMES,
  REFRESH_PROBE_FRAMES,
} from './apply-tier.ts';
export {
  browserTierEnv,
  configureTier,
  refreshFromIntervals,
  type TierEnv,
  type TierState,
} from './configure.ts';

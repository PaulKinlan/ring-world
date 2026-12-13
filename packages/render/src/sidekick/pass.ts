// Sidekick SK4 flying survey drone, landing skids, and working effects (?flags=sidekick).
// Lazy pass discovery entry (#5766) re-exporting `SidekickDronePass` from `./drone-pass.ts` (#4870).
export {
  createSidekickDronePass,
  default,
  flag,
  SidekickDronePass,
  type SidekickDronePassOptions,
  type SidekickDronePassStats,
} from './drone-pass.ts';

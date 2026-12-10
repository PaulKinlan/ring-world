// Public exports for packages/sim/src/core (#1495, #2049).

export {
  CRAFT_TELEMETRY_EVERY,
  type SimWorkerHandle,
  type SimWorkerOptions,
  startSimWorker,
  VIEW_MESSAGE_EVERY,
} from '../worker.ts';
export {
  applyLook,
  clampPitch,
  wrapAngle,
} from './look.ts';
export {
  type LoopStep,
  MAX_CATCH_UP,
  TickLoop,
} from './loop.ts';
export { startPath, stepPath } from './path.ts';
export {
  type LookConsumed,
  stepWorld,
  TICK_HZ,
  TICK_S,
} from './sim.ts';
export { discoverSystems, orderSystems } from './systems.ts';
export {
  CORE_SYSTEM_IDS,
  discoverCoreSystems,
  discoverLazySystems,
  enabledLazySystems,
  LAZY_SYSTEM_METADATA,
  type LazySystemEntry,
  loadEnabledSystems,
  type SystemMeta,
  sortSystems,
} from './systems-lazy.ts';
export type {
  Clock,
  FlyState,
  PathState,
  SimOutMessage,
  SpinState,
  System,
  TickInput,
  View,
  ViewMode,
  World,
} from './types.ts';
export {
  activeSpinRing,
  createWorld,
  DEFAULT_FOV_RAD,
  setMode,
  setRing,
  setSpin,
  teleport,
} from './world.ts';

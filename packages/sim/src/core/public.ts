// Public exports for packages/sim/src/core (#1495, #2049).

export {
  type CameraFovSimMessage,
  CRAFT_TELEMETRY_EVERY,
  isCameraFovSimMessage,
  isSidekickPlaceSimMessage,
  isSidekickSessionSimMessage,
  type SidekickPlaceSimMessage,
  type SidekickSessionSimMessage,
  type SimWorkerHandle,
  type SimWorkerOptions,
  startSimWorker,
  type TrustedSidekickSession,
  VIEW_MESSAGE_EVERY,
} from '../worker.ts';
export { setLandPermissions } from './land-permissions.ts';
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
} from './sim.ts';
export { discoverSystems, orderSystems } from './systems.ts';
export { CORE_SYSTEM_IDS, discoverCoreSystems, sortSystems } from './systems-core.ts';
export {
  discoverLazySystems,
  enabledLazySystems,
  LAZY_SYSTEM_METADATA,
  type LazySystemEntry,
  loadEnabledSystems,
  type SystemMeta,
} from './systems-lazy.ts';
export { TICK_HZ, TICK_S } from './tick-hz.ts';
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
  clampBaseFovRad,
  clampFovDeg,
  createWorld,
  DEFAULT_FOV_DEG,
  DEFAULT_FOV_RAD,
  getBaseFovRad,
  horizontalFovDegToVerticalRad,
  MAX_DYNAMIC_FOV_RAD,
  MAX_FOV_DEG,
  MAX_FOV_RAD,
  MIN_FOV_DEG,
  MIN_FOV_RAD,
  setFovDeg,
  setFovRad,
  setMode,
  setRing,
  setSpin,
  teleport,
  verticalFovRadToHorizontalDeg,
} from './world.ts';

// Public exports for packages/sim/src/player (#1495, #2049).
export { createHeightFieldGround } from './capsule.ts';
export {
  createFlatGround,
  EYE_HEIGHT_M,
  RUN_SPEED_MPS,
  WALK_SPEED_MPS,
  wrapPlayerAbsS,
  wrapPlayerDeltaS,
} from './geom.ts';
export {
  type PlacementResult,
  resolvePlacement,
  type SafePlacementOptions,
  safePlacement,
} from './place.ts';
export { defaultGroundForRing } from './ring-ground.ts';
export {
  getPlayerState,
  getTraversalFeelState,
  placePlayer,
  setPlayerGround,
  setTraversalFeelWalkPace,
} from './system.ts';
export {
  setTraversalFeelReducedMotion,
  TRAVERSAL_FEEL,
  TRAVERSAL_FEEL_FLAG,
  type TraversalFeelState,
} from './traversal-feel.ts';

// Kinematic capsule controller and local-frame floating-origin physics (21, PR 8).
export { createHeightFieldGround } from './capsule-heightfield.ts';
export { didLastStepUseSupportCache, stepCapsule } from './capsule-step.ts';
export {
  CAPSULE_HEIGHT_M,
  CAPSULE_RADIUS_M,
  type CapsuleState,
  createCapsuleState,
  getFootPos,
  type HeightFn,
  isWalkableNormal,
  JUMP_HEIGHT_AT_1G_M,
  JUMP_VELOCITY_MPS,
  localToRingPos,
  MAX_CAPSULE_STEP_HEIGHT_M,
  MAX_FALL_SPEED_MPS,
  MAX_WALKABLE_SLOPE_RAD,
  MIN_WALKABLE_NORMAL_H,
  REBASE_DISTANCE_M,
  rebaseOrigin,
  resetCapsule,
  ringPosToLocal,
  type SpinFrame,
} from './capsule-types.ts';
export {
  createFlatGround,
  EYE_HEIGHT_M,
  isFiniteRingPos,
  isValidCircumference,
  RUN_SPEED_MPS,
  STANDARD_GRAVITY_MPS2,
  WALK_SPEED_MPS,
  wrapPlayerAbsS,
  wrapPlayerDeltaS,
} from './geom.ts';
export { invalidateCapsuleSupportCache } from './support-cache.ts';

// Device orientation as a look source (task input-device-orientation, design 43).
export {
  createOrientationLook,
  isOrientationReading,
  ORIENTATION_MOVING_DEG_PER_S,
  ORIENTATION_PITCH_SETTLE_MS,
  ORIENTATION_SMOOTH_MOVING_MS,
  ORIENTATION_SMOOTH_STILL_MS,
  type OrientationLook,
  type OrientationLookOptions,
  type OrientationReading,
  type OrientationSmoothing,
  type OrientationTarget,
  watchOrientationAvailable,
} from './look.ts';
export {
  type Attitude,
  orientationToQuat,
  type Quat,
  quatAttitude,
  quatForward,
  quatUp,
  type Vec3,
} from './quat.ts';

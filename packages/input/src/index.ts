// @arcward/input: Main-thread input capture into the shared input snapshot.
// Public entry point. Other packages may import only from here.
export {
  ACTIONS,
  type Action,
  type Bindings,
  compileBindings,
  defaultBindings,
  keyboardLookBindings,
  mouseCode,
  SPEED_STEP,
  VIRTUAL_CODES,
  type VirtualAction,
} from './bindings.ts';
export {
  type DragLookOptions,
  type InputHandle,
  type InputOptions,
  startInput,
  type TouchOptions,
  type TouchStickState,
} from './capture.ts';
export { type GamepadOptions, PAD, padCode, shapeStick } from './gamepad.ts';
export {
  type Attitude,
  createOrientationLook,
  isOrientationReading,
  type OrientationLook,
  type OrientationLookOptions,
  type OrientationReading,
  type OrientationSmoothing,
  type OrientationTarget,
  orientationToQuat,
  type Quat,
  quatAttitude,
  quatForward,
  quatUp,
  type Vec3,
  watchOrientationAvailable,
} from './orientation/index.ts';
export {
  createWheelLimiter,
  WHEEL_MAX_BURST_PX,
  WHEEL_MAX_RATE_PX_PER_MS,
  WHEEL_SCALE,
  type WheelLimiter,
} from './wheel.ts';

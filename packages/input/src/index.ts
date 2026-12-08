// @arcward/input: Main-thread input capture into the shared input snapshot.
// Public entry point. Other packages may import only from here.
export {
  ACTIONS,
  type Action,
  type Bindings,
  compileBindings,
  defaultBindings,
  mouseCode,
  SPEED_STEP,
} from './bindings.ts';
export {
  type DragLookOptions,
  type InputHandle,
  type InputOptions,
  startInput,
} from './capture.ts';
export { type GamepadOptions, PAD, padCode, shapeStick } from './gamepad.ts';
export {
  createTapLatch,
  DISCRETE_BUTTON_MASK,
  TAP_LATCH_MS,
  type TapLatch,
} from './tap-latch.ts';
export {
  createWheelLimiter,
  WHEEL_MAX_BURST_PX,
  WHEEL_MAX_RATE_PX_PER_MS,
  WHEEL_SCALE,
  type WheelLimiter,
} from './wheel.ts';

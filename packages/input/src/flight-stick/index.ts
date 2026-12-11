// Flight stick and throttle profile on the Gamepad path (task input-flight-stick, design 47).
export {
  emptyStickActions,
  mergeStickActions,
  readHat,
  type StickActions,
  shapeStickAxis,
  shapeThrottle,
  stickToActions,
} from './actions.ts';
export {
  applyStickOverride,
  DEFAULT_STICK_PROFILE,
  detectStick,
  guessStickProfile,
  knownSticks,
  type StickAxis,
  type StickDetection,
  type StickKind,
  type StickOverride,
  type StickOverrides,
  type StickProfile,
  type StickSnapshot,
  type StickThrottle,
  sanitizeStickOverride,
  stickVendorProduct,
} from './profile.ts';

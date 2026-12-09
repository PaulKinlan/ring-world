// Public exports for packages/sim/src/cylinder-physics (#2219).
export {
  type AxialMicrogravityState,
  axialMicrogravityState,
  type CoriolisDeflectionHint,
  type CoriolisOptions,
  CYLINDER_G0_MPS2,
  type CylinderAcceleration,
  type CylinderPhysicsSpec,
  type CylinderVelocity,
  coriolisAcceleration,
  cylinderAngularVelocityRadS,
  cylinderRimSpeedMps,
  DEFAULT_CORIOLIS_COMFORT_SCALE,
  effectiveGravityAt,
  isClosedCylinderPhysics,
  type MicrogravityZone,
} from './physics.ts';

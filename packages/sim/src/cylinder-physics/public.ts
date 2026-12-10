// Public exports for packages/sim/src/cylinder-physics (#2219).
export {
  type AxialMicrogravityState,
  axialMicrogravityState,
  type CoriolisDeflectionHint,
  CYLINDER_G0_MPS2,
  type CylinderAcceleration,
  type CylinderPhysicsSpec,
  type CylinderVelocity,
  coriolisAcceleration,
  coriolisAccelerationInto,
  cylinderAngularVelocityRadS,
  cylinderRimSpeedMps,
  effectiveGravityAt,
  isClosedCylinderPhysics,
  type MicrogravityZone,
  type MutableCylinderAcceleration,
} from './physics.ts';

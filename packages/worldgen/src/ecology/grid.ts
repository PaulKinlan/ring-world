// Coarse ring-wide fixed-point ecology grid facade (task worldgen-ecology-grid, design 12).
// Pure integer arithmetic inside `stepEcologyCols` with zero heap allocations and bit-for-bit
// column-slice equivalence across the `s = 0` toroidal wrap seam.
export { createEcologyGrid, createEcologyGridTs } from './grid-create.ts';
export {
  applyCellDelta,
  sampleEcologyInto,
  setCellDamage,
  totalSpeciesMass,
} from './grid-ops.ts';
export {
  commitEcologyStep,
  stepEcologyCols,
  stepEcologyColsTs,
  stepEcologyGrid,
} from './grid-step.ts';
export {
  type CreateEcologyGridOptions,
  type EcologyGrid,
  type EcologyStepConfig,
  ecologyCellIndex,
  type RingSpec,
  type SampleEcologyOptions,
} from './grid-types.ts';

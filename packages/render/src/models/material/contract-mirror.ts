// Local mirror of the `contract-models` constants this task reads (#1095, PR 1089,
// `packages/core/src/models.ts`). Delete this file and import from `@arcward/core` once the
// contract merges (AGENTS.md "Stage downstream tasks in parallel with local mirrors").

/** Bytes per vertex in `masks`, and what each byte holds (0..255). */
export const MODEL_MASK_BYTES = 4;
export const MODEL_MASK = { materialId: 0, ambientOcclusion: 1, edgeWear: 2, spare: 3 } as const;

/** Most material ids in one model (`MODEL_LIMITS[kind].maxMaterials` is 8 for every kind). */
export const MODEL_MAX_MATERIALS = 8;

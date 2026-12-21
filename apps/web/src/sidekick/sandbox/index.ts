// Public barrel for the `?flags=sidekick-build` layout script sandbox (Design 77 §6, Issue #7196).
// Kept lazily isolated: never imported on the default game boot path.
export {
  BLUEPRINT_GRID_M,
  BLUEPRINT_MAX_FOOTPRINT_M,
  BLUEPRINT_MAX_HEIGHT_M,
  BLUEPRINT_MAX_PARTS,
  BLUEPRINT_STEP_H_M,
  type Blueprint,
  type BlueprintPart,
  type BuildingPartKind,
  isBlueprint,
} from '@arcward/core';
export {
  BUILDING_PART_KINDS,
  type SandboxBlueprintErrorCode,
  type SandboxBlueprintValidation,
  validateSandboxBlueprint,
} from './blueprint-output.ts';
export {
  createLayoutWorkerHost,
  type LayoutRuntimeLoader,
  type LayoutWorkerHost,
} from './host.ts';
export {
  deepFreeze,
  type LayoutWorkerRequest,
  type LayoutWorkerResponse,
  measureUtf8Bytes,
  type PreparedSandboxInput,
  prepareSandboxInput,
  SANDBOX_MAX_MEMORY_BYTES,
  SANDBOX_MAX_OUTPUT_BYTES,
  SANDBOX_MAX_PARTS,
  SANDBOX_MAX_SOURCE_BYTES,
  SANDBOX_MAX_STACK_BYTES,
  SANDBOX_MAX_WALL_MS,
  SANDBOX_TOO_BIG_MESSAGE,
  type SandboxCatalogEntry,
  type SandboxErrorCode,
  type SandboxInput,
  type SandboxResult,
  type SandboxSiteInput,
  type SandboxTiming,
  userMessageForError,
} from './limits.ts';
export {
  type RunLayoutScriptOptions,
  type RunLayoutScriptRequest,
  runLayoutScript,
} from './runner.ts';
export {
  buildGuestFinalizeScript,
  buildGuestLockdownScript,
  createQuickJsRuntimeAdapter,
  OUTPUT_TOO_LARGE_SENTINEL,
  type QuickJsContextLike,
  type QuickJsEvalResultLike,
  type QuickJsHandleLike,
  type QuickJsModuleLoader,
  type QuickJsRuntimeLike,
  type QuickJsWasmModuleLike,
  type SandboxEvalOptions,
  type SandboxEvalResult,
  type SandboxRuntimeAdapter,
} from './runtime.ts';

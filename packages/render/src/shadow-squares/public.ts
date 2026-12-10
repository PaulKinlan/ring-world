// Public barrel for Niven's Ringworld Orbiting Shadow-Square Eclipse Curtain,
// Tether Filaments & Rim Twilight Glow pass (`?flags=shadow-squares`).
export {
  computeShadowSquaresStateInto,
  createShadowSquaresState,
  evaluateShadowSquareRayCpu,
  packShadowSquaresUniforms,
  safeCameraAbsS,
  shadowSquareEdgeAngleRad,
  shouldSkipShadowSquares,
} from './math.ts';
export {
  buildShadowSquaresShaderWgsl,
  createShadowSquaresPass,
  SHADOW_SQUARES_SHADER_F16_WGSL,
  SHADOW_SQUARES_SHADER_WGSL,
  ShadowSquaresPass,
} from './pass.ts';
export {
  type MutableShadowSquaresState,
  SHADOW_SQUARES_FLAG,
  SHADOW_SQUARES_MAX_HDR,
  SHADOW_SQUARES_PASS_ORDER,
  SHADOW_SQUARES_UNDERGROUND_DEPTH_M,
  SHADOW_SQUARES_UNDERGROUND_ENCLOSURE,
  SHADOW_SQUARES_UNDERGROUND_H_M,
  SHADOW_SQUARES_UNIFORM_BYTES,
  SHADOW_SQUARES_UNIFORM_FLOATS,
  type ShadowSquaresDebugOverride,
  type ShadowSquaresOptions,
  type ShadowSquaresStats,
} from './types.ts';

// Shared composable WGSL snippet library and pure TypeScript mirrors (#187).
export { composeWgsl } from './compose.ts';
export {
  CYLINDER_MATH_WGSL,
  cylinderCamRelPos,
  cylinderRotateNormal,
  sincSafe,
} from './cylinder.ts';
export {
  DEPTH_RECONSTRUCT_WGSL,
  linearDepthFromReversedZ,
  pixelToNdc,
  unprojectReversedZ,
} from './depth.ts';
export { OCTAHEDRAL_WGSL, octDecode, octEncode } from './octahedral.ts';

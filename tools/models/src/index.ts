// @arcward/tool-models. Each task adds its own exports here.

// tools-model-glb: the runtime .glb subset.
export {
  decodeModelGlb,
  type EncodeModelOptions,
  encodeModelGlb,
  GlbFormatError,
} from './glb/glb.ts';
export { bakeMasks } from './glb/masks.ts';
export { octDecode, octEncode } from './glb/octahedral.ts';

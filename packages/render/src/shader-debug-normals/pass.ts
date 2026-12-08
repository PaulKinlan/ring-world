// URL-flag entry point for `?flags=shader-debug-normals` (reconstructed world-space surface normals).
import type { RenderPassFactory } from '@arcward/core';
import { ShaderDebugPass } from '../shader-debug/pass.ts';

export const flag = 'shader-debug-normals';

const factory: RenderPassFactory = () => new ShaderDebugPass({ mode: 'normals' });
export default factory;

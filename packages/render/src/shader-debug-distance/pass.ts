// URL-flag entry point for `?flags=shader-debug-distance` (logarithmic distance contour rings).
import type { RenderPassFactory } from '@arcward/core';
import { ShaderDebugPass } from '../shader-debug/pass.ts';

export const flag = 'shader-debug-distance';

const factory: RenderPassFactory = () => new ShaderDebugPass({ mode: 'distance' });
export default factory;

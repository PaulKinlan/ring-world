// URL-flag entry point for `?flags=shader-debug-depth` (full-screen reversed-Z depth heatmap).
import type { RenderPassFactory } from '@arcward/core';
import { ShaderDebugPass } from '../shader-debug/pass.ts';

export const flag = 'shader-debug-depth';

const factory: RenderPassFactory = () => new ShaderDebugPass({ mode: 'depth' });
export default factory;

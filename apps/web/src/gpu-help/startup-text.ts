import type { UnsupportedReason } from '../mobile/quality/classify-fatal.ts';

// Lazy copy shared by both failure surfaces. Never interpolate browser errors or GPU info.
export const startupBody: Record<UnsupportedReason, string> = {
  'no-webgpu': 'Arcward draws its world with WebGPU, and this browser does not offer it.',
  'worker-unavailable': 'WebGPU is unavailable in the render worker that draws Arcward’s world.',
  'no-adapter':
    'This browser exposes WebGPU (navigator.gpu), but returned no graphics adapter when Arcward requested one.',
  'adapter-request': 'The WebGPU adapter request failed before Arcward could start drawing.',
  'device-create':
    'WebGPU found an adapter but could not create the graphics device Arcward needs.',
  'canvas-context': 'Arcward could not set up the WebGPU canvas to display the world.',
  'device-lost': 'The graphics device was lost and could not be brought back.',
};

export const startupAdvice =
  'Arcward needs a browser and graphics driver that support full WebGPU. Try updating your browser and system, or open this link on another device with WebGPU support.';

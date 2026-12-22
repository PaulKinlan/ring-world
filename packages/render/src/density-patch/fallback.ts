import { meshDensityChunk } from '../digging/surface-nets.ts';
import type { Frame } from './gpu.ts';
import { field } from './patch.ts';
import { camera, light, sky, star } from './scene.ts';

// Last resort for adapter-null/device loss. Painter's preview only, never benchmarked.
export function meshPreview(ctx: CanvasRenderingContext2D, f: Frame) {
  const { width, height } = ctx.canvas;
  const { positions, normals, indices } = meshDensityChunk(field(f.cut, f.step));
  const { eye, forward } = camera(f.view, f.pan);
  const [s = 0, u = 0, h = 0] = eye;
  const [x = 0, y = 0, z = 0] = forward;
  const horizontal = Math.hypot(x, y);
  function project(i: number) {
    const a = (positions[3 * i] ?? 0) - s,
      b = (positions[3 * i + 1] ?? 0) - u,
      c = (positions[3 * i + 2] ?? 0) - h;
    const d = a * x + b * y + c * z;
    const scale = (height * 1.1) / d;
    return {
      d,
      left: width / 2 + (scale * (b * x - a * y)) / horizontal,
      top: height / 2 - scale * (c * horizontal - (z * (a * x + b * y)) / horizontal),
    };
  }
  const triangles = [];
  for (let i = 0; i < indices.length; i += 3) {
    const index = indices[i] ?? 0;
    const a = project(index),
      b = project(indices[i + 1] ?? 0),
      c = project(indices[i + 2] ?? 0);
    if (Math.min(a.d, b.d, c.d) < 0.2) continue;
    const lambert = Math.max(
      0,
      light.sunDirLocal.reduce((sum, v, j) => sum + (v * (normals[index * 4 + j] ?? 0)) / 127, 0),
    );
    triangles.push({ a, b, c, lambert, d: a.d + b.d + c.d });
  }
  ctx.fillStyle = `rgb(${sky.map((v) => 255 * Math.sqrt(v)).join(' ')})`;
  ctx.fillRect(0, 0, width, height);
  for (const { a, b, c, lambert } of triangles.sort((a, b) => b.d - a.d)) {
    ctx.fillStyle = `rgb(${star.map((v, i) => 175 * Math.sqrt(v * lambert + (sky[i] ?? 0) * 0.3)).join(' ')})`;
    ctx.beginPath();
    ctx.moveTo(a.left, a.top);
    ctx.lineTo(b.left, b.top);
    ctx.lineTo(c.left, c.top);
    ctx.closePath();
    ctx.fill();
  }
}

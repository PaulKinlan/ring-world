// Pure-CPU Canvas2D Live Agent Perception Lens ("How the AI sees Arcward").
// Renders `@arcward/sim`'s `17×17` ego-oriented `AgentLocalGrid` (height shading, biome colour,
// walkability mask, landmark overlays, and center AI heading chevron) with zero GPU/DOM bloat.
import type { AgentLocalGrid } from '@arcward/sim';

export interface PerceptionCanvas2DLike {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  arc(x: number, y: number, r: number, start: number, end: number): void;
  fill(): void;
  stroke(): void;
}

const SURFACE_BASE_RGB: Readonly<Record<string, readonly [number, number, number]>> = {
  W: [32, 96, 168], // water
  S: [194, 168, 118], // sand
  G: [66, 134, 84], // grass / forest
  R: [122, 126, 136], // rock / slope
  I: [204, 224, 240], // snow / ice
  F: [188, 146, 88], // foundation / structure
  B: [42, 34, 52], // rim boundary
};

function clampByte(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(255, Math.round(v)));
}

function cellColor(code: string, elevDeltaDm: number, walkable: boolean): string {
  const base = SURFACE_BASE_RGB[code] ?? [92, 102, 118];
  // Subtle topographic relief lift from relative decimetres (-300..+300 dm -> -36..+36 RGB).
  const elevShift = Math.max(-36, Math.min(36, (elevDeltaDm / 250) * 32));
  const dim = walkable ? 1 : 0.72;
  const r = clampByte((base[0] + elevShift) * dim);
  const g = clampByte((base[1] + elevShift) * dim);
  const b = clampByte((base[2] + elevShift) * dim);
  return `rgb(${r},${g},${b})`;
}

/**
 * Draws an ego-oriented `AgentLocalGrid` onto a Canvas2D context (`row 0 = farthest ahead`).
 * Returns the number of cells drawn (useful for deterministic unit tests).
 */
export function renderPerceptionGridCanvas(
  ctx: PerceptionCanvas2DLike,
  width: number,
  height: number,
  grid: AgentLocalGrid | null,
): number {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#0b1220';
  ctx.fillRect(0, 0, w, h);

  if (!grid || grid.size < 1) return 0;
  const n = grid.size;
  const cellW = w / n;
  const cellH = h / n;
  let drawn = 0;

  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const idx = row * n + col;
      const code = grid.surface[idx] ?? '?';
      const dm = grid.elevDeltaDm[idx] ?? 0;
      const walkable = (grid.walkable[idx] ?? '1') === '1';
      ctx.fillStyle = cellColor(code, dm, walkable);
      const x = col * cellW;
      const y = row * cellH;
      ctx.fillRect(x, y, Math.ceil(cellW), Math.ceil(cellH));

      // Subtle dark diagonal slash marks impassable slopes/deep water/rim cells.
      if (!walkable && code !== 'W') {
        ctx.strokeStyle = 'rgba(12, 16, 26, 0.55)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 1, y + cellH - 1);
        ctx.lineTo(x + cellW - 1, y + 1);
        ctx.stroke();
      }
      drawn++;
    }
  }

  // Draw radar overlays (landmarks = warm gold, explorers = bright cyan, cairns/other = violet).
  for (const ov of grid.overlays) {
    if (ov.row < 0 || ov.row >= n || ov.col < 0 || ov.col >= n) continue;
    const cx = (ov.col + 0.5) * cellW;
    const cy = (ov.row + 0.5) * cellH;
    ctx.fillStyle =
      ov.kind === 'landmark' ? '#ffd166' : ov.kind === 'explorer' ? '#5ef2ff' : '#d29bff';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(2.2, Math.min(cellW, cellH) * 0.34), 0, Math.PI * 2);
    ctx.fill();
  }

  // Center ego AI chevron pointing ahead (up toward row 0).
  const midX = w * 0.5;
  const midY = h * 0.5;
  const rad = Math.max(4, Math.min(cellW, cellH) * 0.58);
  ctx.fillStyle = '#5ef2ff';
  ctx.strokeStyle = '#07111e';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(midX, midY - rad);
  ctx.lineTo(midX + rad * 0.78, midY + rad * 0.72);
  ctx.lineTo(midX, midY + rad * 0.28);
  ctx.lineTo(midX - rad * 0.78, midY + rad * 0.72);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  return drawn;
}

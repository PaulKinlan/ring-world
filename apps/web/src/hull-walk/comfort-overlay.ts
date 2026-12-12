// Comfort overlay for the hull walk (task web-hull-walk, design 60): a floor grid on the hull
// and a fixed artificial horizon, drawn on a pointer-transparent Canvas 2D layer.
import type { HullWalkComfortSettings } from './types.ts';

/** World-overlay rung (0..9): below `.aw-ui`, above the canvas. */
export const HULL_COMFORT_OVERLAY_Z_INDEX = 6;
const GRID_LINES = 9;

export interface HullComfortOverlay {
  readonly canvas: HTMLCanvasElement;
  draw(visible: boolean, comfort: HullWalkComfortSettings, rollRad: number): void;
  destroy(): void;
}

export function createHullComfortOverlay(doc: Document): HullComfortOverlay {
  const canvas = doc.createElement('canvas');
  canvas.className = 'aw-hw-comfort';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = `position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:${HULL_COMFORT_OVERLAY_Z_INDEX};`;
  canvas.hidden = true;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    ctx = null;
  }
  let lastKey = '';

  return {
    canvas,
    draw(visible, comfort, rollRad) {
      const show = visible && (comfort.showFloorGrid || comfort.fixedHorizon);
      canvas.hidden = !show;
      if (!show || !ctx) {
        lastKey = '';
        return;
      }
      const w = Math.max(1, Math.round(canvas.clientWidth || 640));
      const h = Math.max(1, Math.round(canvas.clientHeight || 360));
      const key = `${w}x${h}:${comfort.showFloorGrid}:${comfort.fixedHorizon}:${rollRad.toFixed(3)}`;
      if (key === lastKey) return;
      lastKey = key;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.rotate(comfort.fixedHorizon ? 0 : rollRad);
      if (comfort.showFloorGrid) {
        // A receding grid "above" the viewer: the hull is overhead when hanging from it.
        ctx.strokeStyle = 'rgba(148, 220, 255, 0.28)';
        ctx.lineWidth = 1;
        const top = -h / 2;
        for (let i = 0; i < GRID_LINES; i++) {
          const t = (i + 1) / (GRID_LINES + 1);
          const y = top + (h / 2) * t * t;
          ctx.beginPath();
          ctx.moveTo(-w, y);
          ctx.lineTo(w, y);
          ctx.stroke();
        }
        for (let i = -GRID_LINES; i <= GRID_LINES; i++) {
          ctx.beginPath();
          ctx.moveTo((i * w) / GRID_LINES, top);
          ctx.lineTo((i * w) / (GRID_LINES * 6), 0);
          ctx.stroke();
        }
      }
      if (comfort.fixedHorizon) {
        ctx.strokeStyle = 'rgba(255, 236, 170, 0.75)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-w * 0.45, 0);
        ctx.lineTo(-w * 0.06, 0);
        ctx.moveTo(w * 0.06, 0);
        ctx.lineTo(w * 0.45, 0);
        ctx.stroke();
      }
      ctx.restore();
    },
    destroy() {
      canvas.remove();
      ctx = null;
    },
  };
}

// 6-view turnaround contact-sheet PNG compositor with projected feedback pin callouts (#5860).
import {
  projectWorldPointToScreen,
  type SculptCameraState,
  type TurnaroundViewId,
} from './camera.ts';
import type { FeedbackPin } from './feedback-pins.ts';

interface TurnaroundCapturedTile {
  readonly viewId: TurnaroundViewId;
  readonly label: string;
  readonly camera: SculptCameraState;
  readonly image: CanvasImageSource;
  readonly width: number;
  readonly height: number;
}

interface TurnaroundSheetOptions {
  readonly modelId: string;
  readonly summaryLine: string;
  readonly pins: readonly FeedbackPin[];
  readonly sheetWidth?: number;
  readonly sheetHeight?: number;
}

/**
 * Composites 6 turnaround renders into a 3x2 labeled PNG contact sheet, projecting numbered
 * 3D feedback pins onto each tile where visible and attaching a footer legend when pins exist.
 */
export function composeTurnaroundSheetCanvas(
  tiles: readonly TurnaroundCapturedTile[],
  opts: TurnaroundSheetOptions,
): HTMLCanvasElement {
  const sheetW = opts.sheetWidth ?? 1920;
  const sheetH = opts.sheetHeight ?? 1080;
  const headerH = 54;
  const footerH = opts.pins.length > 0 ? 52 : 24;
  const cols = 3;
  const rows = 2;
  const pad = 12;
  const cellW = Math.floor((sheetW - pad * (cols + 1)) / cols);
  const cellH = Math.floor((sheetH - headerH - footerH - pad * (rows + 1)) / rows);

  const canvas = document.createElement('canvas');
  canvas.width = sheetW;
  canvas.height = sheetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to acquire 2D context for turnaround sheet');

  ctx.fillStyle = '#090d14';
  ctx.fillRect(0, 0, sheetW, sheetH);

  // Header bar.
  ctx.fillStyle = '#111824';
  ctx.fillRect(0, 0, sheetW, headerH);
  ctx.fillStyle = '#eef3fb';
  ctx.font = '600 20px ui-monospace, Menlo, monospace';
  ctx.fillText(`ARCWARD /wb/sculpt/ · ${opts.modelId}`, 20, 34);

  ctx.fillStyle = '#9bb2cc';
  ctx.font = '14px ui-monospace, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.fillText(opts.summaryLine, sheetW - 20, 33);
  ctx.textAlign = 'left';

  for (let i = 0; i < Math.min(6, tiles.length); i++) {
    const tile = tiles[i];
    if (!tile) continue;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x0 = pad + col * (cellW + pad);
    const y0 = headerH + pad + row * (cellH + pad);

    ctx.fillStyle = '#0e1522';
    ctx.fillRect(x0, y0, cellW, cellH);

    // Aspect-preserving draw into cell.
    const srcAspect = Math.max(0.1, tile.width / Math.max(1, tile.height));
    const dstAspect = cellW / Math.max(1, cellH);
    let dw = cellW;
    let dh = cellH;
    let dx = x0;
    let dy = y0;
    if (srcAspect > dstAspect) {
      dh = Math.round(cellW / srcAspect);
      dy = y0 + Math.floor((cellH - dh) * 0.5);
    } else {
      dw = Math.round(cellH * srcAspect);
      dx = x0 + Math.floor((cellW - dw) * 0.5);
    }
    ctx.drawImage(tile.image, dx, dy, dw, dh);

    // Tile border + label chip.
    ctx.strokeStyle = 'rgba(148, 184, 224, 0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, cellW - 1, cellH - 1);

    ctx.fillStyle = 'rgba(9, 13, 20, 0.78)';
    ctx.fillRect(x0 + 8, y0 + 8, 130, 24);
    ctx.fillStyle = '#f3f7fa';
    ctx.font = '600 12px ui-monospace, Menlo, monospace';
    ctx.fillText(tile.label.toUpperCase(), x0 + 16, y0 + 24);

    // Project feedback pins onto this tile if caller supplied a viewProj-compatible camera helper.
    if (opts.pins.length > 0 && tile.camera) {
      drawPinsForTile(ctx, tile, dx, dy, dw, dh, opts.pins);
    }
  }

  // Footer pin notes legend.
  if (opts.pins.length > 0) {
    ctx.fillStyle = '#0d131d';
    ctx.fillRect(0, sheetH - footerH, sheetW, footerH);
    ctx.fillStyle = '#ffc872';
    ctx.font = '13px ui-monospace, Menlo, monospace';
    const legend = opts.pins
      .slice(0, 6)
      .map((p) => `#${p.id}: ${p.note}`)
      .join('   |   ');
    ctx.fillText(legend, 20, sheetH - 20, sheetW - 40);
  }

  return canvas;
}

function drawPinsForTile(
  ctx: CanvasRenderingContext2D,
  tile: TurnaroundCapturedTile & { readonly viewProj?: Float32Array },
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  pins: readonly FeedbackPin[],
): void {
  const vp = (tile as { readonly viewProj?: Float32Array }).viewProj;
  if (!vp) return;
  for (const pin of pins) {
    const p = projectWorldPointToScreen(pin.position, vp, dw, dh);
    if (!p.visible) continue;
    const px = dx + p.x;
    const py = dy + p.y;
    ctx.beginPath();
    ctx.arc(px, py, 11, 0, Math.PI * 2);
    ctx.fillStyle = '#ffc872';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#0a0d14';
    ctx.stroke();
    ctx.fillStyle = '#0a0d14';
    ctx.font = '700 11px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(String(pin.id), px, py + 4);
    ctx.textAlign = 'left';
  }
}

export async function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolveBlob, rejectBlob) => {
    canvas.toBlob((blob) => {
      if (blob) resolveBlob(blob);
      else rejectBlob(new Error('Failed to encode PNG turnaround sheet'));
    }, 'image/png');
  });
}

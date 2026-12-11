// The "vista of the day" stamp drawn onto a solved hunt's postcard. Canvas 2D only: no markup,
// no images, no external fonts.

export interface VistaStampText {
  /** The hunt's date, `YYYY-MM-DD`. */
  readonly date: string;
  /** The province the place lies in. */
  readonly province: string;
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Draws the round stamp in the top right corner of a `width` x `height` picture. */
export function drawVistaStamp(
  ctx: Ctx2D,
  width: number,
  height: number,
  text: VistaStampText,
): void {
  const r = Math.max(36, Math.min(width, height) * 0.085);
  const cx = width - r * 1.45;
  const cy = r * 1.45;
  const ink = 'rgba(255, 214, 150, 0.92)';
  ctx.save();
  try {
    ctx.translate(cx, cy);
    ctx.rotate(-0.21);
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = r * 0.12;
    ctx.fillStyle = 'rgba(20, 14, 8, 0.38)';
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(2, r * 0.06);
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.96, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = Math.max(1, r * 0.025);
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.82, 0, Math.PI * 2);
    ctx.stroke();

    // A small arch over a star: the ring seen from the ground.
    ctx.lineWidth = Math.max(1.5, r * 0.045);
    ctx.beginPath();
    ctx.arc(0, r * 0.2, r * 0.42, Math.PI * 1.12, Math.PI * 1.88);
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(0, -r * 0.02, r * 0.07, 0, Math.PI * 2);
    ctx.fill();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(r * 0.17)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.fillText('VISTA OF THE DAY', 0, -r * 0.52, r * 1.5);
    ctx.font = `600 ${Math.round(r * 0.19)}px ui-monospace, Menlo, Consolas, monospace`;
    ctx.fillText(text.date, 0, r * 0.3, r * 1.4);
    ctx.font = `500 ${Math.round(r * 0.13)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.fillText(text.province.slice(0, 28).toUpperCase(), 0, r * 0.56, r * 1.2);
  } finally {
    ctx.restore();
  }
}

/** File name of a stamped postcard. */
export function vistaPostcardFilename(ringName: string, date: string): string {
  const safe = (ringName || 'ring')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `arcward-vista-${safe || 'ring'}-${date}.png`;
}

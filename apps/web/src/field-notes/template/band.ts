// The field note written across the top of a postcard (#4916). Canvas 2D only: no markup, no
// images, no external fonts.

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Breaks `text` into at most `maxLines` lines no wider than `maxWidth`; the last one ends "…" if cut. */
export function wrapNote(
  text: string,
  maxWidth: number,
  maxLines: number,
  measure: (line: string) => number,
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (let i = 0; i < words.length; i++) {
    const word = words[i] as string;
    const next = line ? `${line} ${word}` : word;
    if (!line || measure(next) <= maxWidth) {
      line = next;
      continue;
    }
    if (lines.length === maxLines - 1) {
      // No room for another line: cut here.
      let cut = `${line}…`;
      while (cut.length > 1 && measure(cut) > maxWidth) cut = `${cut.slice(0, -2).trimEnd()}…`;
      lines.push(cut);
      return lines;
    }
    lines.push(line);
    line = word;
  }
  if (line) lines.push(line);
  return lines;
}

/** Draws the note in a soft dark band along the top of a `width` x `height` picture. */
export function drawNoteBand(ctx: Ctx2D, width: number, height: number, note: string): void {
  const size = Math.max(13, Math.round(Math.min(width, height) * 0.024));
  const pad = Math.round(size * 1.1);
  ctx.save();
  try {
    ctx.font = `500 ${size}px ui-serif, Georgia, 'Times New Roman', serif`;
    const lines = wrapNote(note, width - pad * 2, 5, (line) => ctx.measureText(line).width);
    const lineHeight = Math.round(size * 1.4);
    const bandHeight = pad * 2 + lines.length * lineHeight;
    const shade = ctx.createLinearGradient(0, 0, 0, bandHeight);
    shade.addColorStop(0, 'rgba(8, 10, 14, 0.72)');
    shade.addColorStop(0.75, 'rgba(8, 10, 14, 0.5)');
    shade.addColorStop(1, 'rgba(8, 10, 14, 0)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, width, bandHeight);
    ctx.fillStyle = 'rgba(244, 238, 226, 0.96)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
    ctx.shadowBlur = size * 0.2;
    lines.forEach((line, i) => {
      ctx.fillText(line, pad, pad + i * lineHeight);
    });
  } finally {
    ctx.restore();
  }
}

/** File name of a postcard that carries its note. */
export function fieldNotePostcardFilename(ringName: string, seed: number): string {
  const safe = (ringName || 'ring')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const id = (seed >>> 0).toString(16).padStart(8, '0');
  return `arcward-field-note-${safe || 'ring'}-${id}.png`;
}

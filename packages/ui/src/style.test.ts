import { describe, expect, it } from 'vitest';
import { UI_CSS } from './style.ts';

type Rgb = readonly [number, number, number];
type Rgba = readonly [number, number, number, number];

function parseColor(raw: string, vars: Map<string, string>): Rgba {
  const value = raw
    .trim()
    .replace(/^var\((--[\w-]+)\)$/, (_, name: string) => vars.get(name) ?? '');
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex?.[1]) {
    const n = hex[1];
    return [
      Number.parseInt(n.slice(0, 2), 16),
      Number.parseInt(n.slice(2, 4), 16),
      Number.parseInt(n.slice(4, 6), 16),
      1,
    ];
  }
  const rgb = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)(?:\s*\/\s*([\d.]+))?\s*\)$/i.exec(value);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] ? Number(rgb[4]) : 1];
  }
  throw new Error(`Unsupported color in style.test.ts: ${raw} -> ${value}`);
}

function compositeOver(fg: Rgba, bg: Rgb): Rgb {
  const a = fg[3];
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
}

function linearize(channel: number): number {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe('UI_CSS badge contrast (WCAG AA)', () => {
  it('keeps ok, warn, and over badges >= 4.5:1 over both bright white and black skies', () => {
    const rootBlock = /\.aw-ui\s*\{([^}]+)\}/.exec(UI_CSS)?.[1];
    expect(rootBlock).toBeDefined();
    const vars = new Map<string, string>();
    for (const match of (rootBlock ?? '').matchAll(/(--aw-[\w-]+)\s*:\s*([^;]+);/g)) {
      if (match[1] && match[2]) vars.set(match[1], match[2].trim());
    }
    const rawPanelBg = vars.get('--aw-bg');
    expect(rawPanelBg).toBeDefined();
    const panelBg = parseColor(rawPanelBg ?? '', vars);

    for (const status of ['ok', 'warn', 'over'] as const) {
      const body = new RegExp(`\\.aw-badge\\[data-status="${status}"\\]\\s*\\{([^}]+)\\}`).exec(
        UI_CSS,
      )?.[1];
      expect(body, `missing rule for .aw-badge[data-status="${status}"]`).toBeDefined();
      const rawColor = /\bcolor:\s*([^;]+);/.exec(body ?? '')?.[1];
      const rawBg = /\bbackground:\s*([^;]+);/.exec(body ?? '')?.[1];
      expect(rawColor).toBeDefined();
      expect(rawBg).toBeDefined();

      const fg = parseColor(rawColor ?? '', vars);
      const badgeBg = parseColor(rawBg ?? '', vars);
      for (const sky of [[255, 255, 255] as const, [0, 0, 0] as const]) {
        const effectiveBg = compositeOver(badgeBg, compositeOver(panelBg, sky));
        const effectiveFg = compositeOver(fg, effectiveBg);
        expect(
          contrastRatio(effectiveFg, effectiveBg),
          `${status} badge over rgb(${sky.join(',')})`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

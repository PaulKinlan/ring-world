import { describe, expect, it } from 'vitest';
import { SCRIM_ALPHA_DEFAULT, SCRIM_ALPHA_MAX, SCRIM_ALPHA_MIN } from './scrim.ts';
import { UI_CSS } from './style.ts';

type Rgb = readonly [number, number, number];
type Rgba = readonly [number, number, number, number];

function parseColor(raw: string, vars: Map<string, string>): Rgba {
  let value = raw.trim();
  for (let pass = 0; pass < 4; pass++) {
    const next = value.replace(/var\(\s*(--[\w-]+)(?:\s*,\s*([^)]+))?\s*\)/g, (_, name, fb) => {
      const resolved = vars.get(name as string);
      if (resolved !== undefined) return resolved;
      return typeof fb === 'string' ? fb.trim() : '';
    });
    if (next === value) break;
    value = next;
  }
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

  it('keeps panel text, dim text, accent, and status badges >= 4.5:1 across adaptive scrim alphas (0.76..0.88), including top --aw-surface-hi highlight', () => {
    const rootBlock = /\.aw-ui\s*\{([^}]+)\}/.exec(UI_CSS)?.[1];
    expect(rootBlock).toBeDefined();
    const vars = new Map<string, string>();
    for (const match of (rootBlock ?? '').matchAll(/(--aw-[\w-]+)\s*:\s*([^;]+);/g)) {
      if (match[1] && match[2]) vars.set(match[1], match[2].trim());
    }
    const surfaceHi = parseColor(vars.get('--aw-surface-hi') ?? '', vars);

    for (const alpha of [SCRIM_ALPHA_MIN, SCRIM_ALPHA_DEFAULT, SCRIM_ALPHA_MAX]) {
      vars.set('--aw-bg-alpha', String(alpha));
      const panelBg = parseColor(vars.get('--aw-bg') ?? '', vars);

      for (const sky of [[255, 255, 255] as const, [0, 0, 0] as const]) {
        const baseBg = compositeOver(panelBg, sky);
        const topHighlightBg = compositeOver(surfaceHi, baseBg);
        const surfaces: readonly [string, Rgb][] = [
          ['base', baseBg],
          ['surface-hi', topHighlightBg],
        ];

        for (const [surfaceName, effectiveBg] of surfaces) {
          for (const token of ['--aw-text', '--aw-dim', '--aw-accent'] as const) {
            const fg = parseColor(vars.get(token) ?? '', vars);
            expect(
              contrastRatio(compositeOver(fg, effectiveBg), effectiveBg),
              `${token} at alpha=${alpha} (${surfaceName}) over rgb(${sky.join(',')})`,
            ).toBeGreaterThanOrEqual(4.5);
          }

          for (const status of ['ok', 'warn', 'over'] as const) {
            const body = new RegExp(
              `\\.aw-badge\\[data-status="${status}"\\]\\s*\\{([^}]+)\\}`,
            ).exec(UI_CSS)?.[1];
            expect(body).toBeDefined();
            const fg = parseColor(/\bcolor:\s*([^;]+);/.exec(body ?? '')?.[1] ?? '', vars);
            const badgeBg = parseColor(
              /\bbackground:\s*([^;]+);/.exec(body ?? '')?.[1] ?? '',
              vars,
            );
            const effectiveBadgeBg = compositeOver(badgeBg, effectiveBg);
            expect(
              contrastRatio(compositeOver(fg, effectiveBadgeBg), effectiveBadgeBg),
              `${status} badge at alpha=${alpha} (${surfaceName}) over rgb(${sky.join(',')})`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });

  it('includes progressive @supports upgrades strictly before forced-colors: active', () => {
    expect(UI_CSS).not.toContain('!important');
    expect(UI_CSS).toContain('@supports (content-visibility: auto)');
    expect(UI_CSS).toContain('content-visibility: auto;');
    expect(UI_CSS).toContain('@supports (reading-flow: grid-rows)');
    expect(UI_CSS).toContain('reading-flow: grid-rows;');
    expect(UI_CSS).toContain('@supports (reading-flow: flex-visual)');
    expect(UI_CSS).toContain('reading-flow: flex-visual;');
    expect(UI_CSS).toContain('@supports (text-box: trim-both cap alphabetic)');
    expect(UI_CSS).toContain('text-box: trim-both cap alphabetic;');
    expect(UI_CSS).toContain('@starting-style');

    const rmIdx = UI_CSS.indexOf('@media (prefers-reduced-motion: reduce)');
    const fcIdx = UI_CSS.indexOf('@media (forced-colors: active)');
    expect(rmIdx).toBeGreaterThan(UI_CSS.indexOf('@starting-style'));
    expect(fcIdx).toBeGreaterThan(rmIdx);
  });

  it('caps both left-column areas via --aw-tl-h / --aw-lh-rotd and wraps launcher pills under 800px height (#4980)', () => {
    expect(UI_CSS).toContain('--aw-lh-rotd: 0px;');
    expect(UI_CSS).toContain('--aw-tl-h');
    expect(UI_CSS).toContain('--aw-lh-controls: 124px;');
    expect(UI_CSS).toContain('--aw-lh-controls: 112px;');
    expect(UI_CSS).toContain('line-height: 1.25;');
    expect(UI_CSS).toContain('.aw-head-label { flex: 0 0 auto; white-space: nowrap; }');
    expect(UI_CSS).toContain('@media (min-width: 641px) and (max-height: 800px)');
    expect(UI_CSS).toContain('.aw-ui .aw-top-left');
  });

  it('enforces >= 44px coarse-pointer tap targets cleanly (#5290)', () => {
    const coarse = UI_CSS.slice(UI_CSS.indexOf('@media (pointer: coarse)'));
    expect(coarse).toContain('min-height: 44px;');
    expect(coarse).toContain('width: 24px; height: 24px;');
  });

  it('keeps core HUD base typography >= 0.875rem (14px), line-height 1.4-1.6, and status badges >= 11px (#5334)', () => {
    const rootBlock = /\.aw-ui\s*\{([^}]+)\}/.exec(UI_CSS)?.[1] ?? '';
    const baseRem = /font-size:\s*calc\(([\d.]+)rem\s*\*\s*var\(--aw-sc\)\);/.exec(rootBlock)?.[1];
    expect(Number(baseRem)).toBeGreaterThanOrEqual(0.875);

    const lh = /line-height:\s*([\d.]+);/.exec(rootBlock)?.[1];
    expect(Number(lh)).toBeGreaterThanOrEqual(1.4);
    expect(Number(lh)).toBeLessThanOrEqual(1.6);

    const badgeBlock = /\.aw-badge\s*\{([^}]+)\}/.exec(UI_CSS)?.[1] ?? '';
    expect(badgeBlock).toContain('font-size: max(0.82em, 0.6875rem);');
  });

  it('bounds portrait mobile top/bottom-right/bottom-left areas inside 100dvh when first-visit privacy card and encounter card coexist (#6781)', () => {
    expect(UI_CSS).not.toContain('!important');
    expect(UI_CSS).not.toContain('.aw-ui[hidden]');
    expect(UI_CSS).toContain(
      'grid-template-rows: minmax(0, auto) minmax(0, 1fr) minmax(0, auto) minmax(0, auto);',
    );
    expect(UI_CSS).toContain('@media (max-width: 640px) and (min-height: 521px)');
    const portraitIdx = UI_CSS.indexOf('@media (max-width: 640px) and (min-height: 521px)');
    const portraitSlice = UI_CSS.slice(portraitIdx);
    expect(portraitSlice).toContain('flex: 0 0 auto;');
    expect(portraitSlice).toContain('var(--aw-br-h, 0px)');
    expect(portraitSlice).toContain('var(--aw-rh-privacy, 0px)');
    expect(portraitSlice).toContain('260px');
    expect(portraitSlice).toContain('154px');
    expect(portraitSlice).toContain('overflow-y: auto;');
  });
});

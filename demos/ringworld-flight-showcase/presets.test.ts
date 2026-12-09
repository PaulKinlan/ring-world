import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildShowcaseUrl,
  RINGWORLD_SHOWCASE_PRESETS,
  SHOWCASE_MODIFIER_FLAGS,
} from './presets.ts';

const DIR = dirname(fileURLToPath(import.meta.url));
const HTML = readFileSync(resolve(DIR, 'index.html'), 'utf8');
const MAIN = readFileSync(resolve(DIR, 'main.ts'), 'utf8');
const README = readFileSync(resolve(DIR, 'README.md'), 'utf8');

function hexLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = hexLuminance(fg);
  const l2 = hexLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('demos/ringworld-flight-showcase launcher (#7994)', () => {
  it('builds canonical @arcward/address round-trip URLs for all 7 Niven + NMS showcase presets', () => {
    const ids = new Set<string>();
    for (const preset of RINGWORLD_SHOWCASE_PRESETS) {
      expect(ids.has(preset.id)).toBe(false);
      ids.add(preset.id);

      const prod = buildShowcaseUrl(preset, 'https://arcward.app');
      const local = buildShowcaseUrl(preset, 'http://localhost:5173', ['fly', 'craft']);

      expect(prod.href).toBe(`https://arcward.app${prod.path}`);
      expect(local.href).toBe(`http://localhost:5173${local.path}`);
      expect(prod.parsedFlags).toEqual([...preset.flags].sort());
      expect(local.parsedFlags).toEqual([...new Set([...preset.flags, 'fly', 'craft'])].sort());
      expect(README).toContain(prod.href);
    }

    const byId = new Map(RINGWORLD_SHOWCASE_PRESETS.map((p) => [p.id, p]));
    expect(byId.get('ringworld-flight')?.flags).toEqual(['ringworld-flight']);
    expect(byId.get('sky-riders-sonic-cone')?.flags).toEqual(['sky-riders', 'craft-sonic-cone']);
    expect(byId.get('warp-spires-tethers')?.flags).toEqual([
      'warp-streaks',
      'rim-spires',
      'space-tethers',
    ]);
    expect(byId.get('shadow-squares')?.flags).toEqual(['shadow-squares']);
    expect(byId.get('boost-overdrive-docks')?.flags).toEqual([
      'boost-overdrive',
      'starship-docks',
    ]);
    expect(byId.get('oneill-option-b-flight')?.gen).toBe('oneill-banded-v1');
    expect(byId.get('fist-of-god-flight')?.gen).toBe('fist-of-god-v1');
    expect(SHOWCASE_MODIFIER_FLAGS.map((m) => m.flag)).toEqual([
      'fly',
      'craft',
      'models',
      'flag-hub',
    ]);
  });

  it('rejects untrusted origins, enforces 0 innerHTML / reducedMotion / forced-colors, and holds WCAG AA >= 4.5:1', () => {
    const preset = RINGWORLD_SHOWCASE_PRESETS[0]!;
    const bad = buildShowcaseUrl(preset, 'javascript:alert(1)' as 'https://arcward.app');
    expect(bad.href.startsWith('/r/')).toBe(true);

    expect(MAIN).not.toContain('innerHTML');
    expect(HTML).not.toContain('innerHTML');
    expect(HTML).toContain('@media (prefers-reduced-motion: reduce)');
    expect(HTML).toContain('@media (forced-colors: active)');
    expect(HTML).toContain('HighlightText');
    expect(HTML).toContain('ButtonFace');
    expect(HTML).toContain('LinkText');

    // WCAG 2.2 AA contrast verification (using exact 0.0722 blue luminance coefficient).
    expect(contrastRatio('#7dd3fc', '#0f172a')).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio('#cbd5e1', '#0f172a')).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio('#f8fafc', '#1e293b')).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio('#f8fafc', '#0369a1')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#f8fafc', '#075985')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#bae6fd', '#070b12')).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio('#93c5fd', '#0f172a')).toBeGreaterThanOrEqual(7.0);
  });
});

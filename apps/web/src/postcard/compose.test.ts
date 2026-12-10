import type { WorldAddress } from '@arcward/core';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import {
  buildPostcardPngMetadata,
  computePostcardSize,
  formatPostcardCaption,
  formatPostcardClock,
  formatPostcardGeneratorLabel,
  formatRingClassLabel,
  hasCuratedPostcardGenerator,
  listPostcardGeneratorIds,
  MAX_POSTCARD_DIM_PX,
  postcardFilename,
  resolvePostcardOptionBBandPairs,
  resolvePostcardOptionBStripLabel,
} from './compose.ts';
import { POSTCARD_OVERLAY_CSS } from './overlay.ts';

const SAMPLE_ADDRESS: WorldAddress = {
  ring: 'amber-hollow',
  sector: 'basne-gen',
  x: 158.72,
  y: 457.73,
  t: 0.51,
  look: [180, 8.2],
  overrides: {},
  flags: ['render-hifi', 'postcard'],
};

describe('postcard formatting helpers', () => {
  it('formats wrapped day fractions as 24-hour HH:MM strings', () => {
    expect(formatPostcardClock(0)).toBe('00:00');
    expect(formatPostcardClock(0.5)).toBe('12:00');
    expect(formatPostcardClock((12 * 60 + 14) / (24 * 60))).toBe('12:14');
    expect(formatPostcardClock(-0.25)).toBe('18:00');
    expect(formatPostcardClock(1.25)).toBe('06:00');
    expect(formatPostcardClock(undefined)).toBe('');
    expect(formatPostcardClock(Number.NaN)).toBe('');
  });

  it('formats known and custom ring class labels consistently', () => {
    expect(formatRingClassLabel('great')).toBe('Great Ring');
    expect(formatRingClassLabel('tuned')).toBe('Tuned Ring');
    expect(formatRingClassLabel('small')).toBe('Small Ring');
    expect(formatRingClassLabel('orbital')).toBe('Orbital Ring');
    expect(formatRingClassLabel('bishop')).toBe('Bishop Ring');
    expect(formatRingClassLabel('custom')).toBe('Custom Ring');
    expect(formatRingClassLabel('toString')).toBe('ToString Ring');
    expect(formatRingClassLabel('constructor')).toBe('Constructor Ring');
    expect(formatRingClassLabel('')).toBe('');
    expect(formatRingClassLabel(undefined)).toBe('');
  });

  it('falls back cleanly when origin is opaque ("null") or empty and guards non-string filename inputs', () => {
    const caption = formatPostcardCaption({
      address: { ring: 'opaque-ring', overrides: {}, flags: [] },
      ringClass: 'toString',
      origin: 'null',
    });
    expect(caption.fullUrl).toBe('/r/opaque-ring');
    expect(caption.displayUrl).toBe('/r/opaque-ring');
    expect(caption.subtitle).toBe('ToString Ring');
    expect(postcardFilename(null as unknown as string, undefined as unknown as string)).toBe(
      'arcward-ring.png',
    );
  });

  it('composes structured caption text and protocol-free canonical link', () => {
    const caption = formatPostcardCaption({
      address: SAMPLE_ADDRESS,
      ringClass: 'great',
      dayFraction: (12 * 60 + 14) / (24 * 60),
      origin: 'https://arcward.app',
    });
    expect(caption.title).toBe('amber-hollow');
    expect(caption.subtitle).toBe('Great Ring · basne-gen · 12:14');
    expect(caption.clock).toBe('12:14');
    expect(caption.fullUrl).toMatch(/^https:\/\/arcward\.app\/r\/amber-hollow\/basne-gen/);
    expect(caption.displayUrl.startsWith('arcward.app/r/amber-hollow/basne-gen')).toBe(true);
    expect(caption.line).toContain('amber-hollow · Great Ring · basne-gen · 12:14 · arcward.app/');
  });

  it('omits empty metadata parts cleanly', () => {
    const caption = formatPostcardCaption({
      address: { ring: 'quiet-band', overrides: {}, flags: [] },
      origin: 'https://arcward.app',
    });
    expect(caption.title).toBe('quiet-band');
    expect(caption.subtitle).toBe('');
    expect(caption.clock).toBe('');
    expect(caption.displayUrl).toBe('arcward.app/r/quiet-band');
  });

  it('sanitizes postcard download filenames', () => {
    expect(postcardFilename('amber-hollow', '12:14')).toBe('arcward-amber-hollow-12-14.png');
    expect(postcardFilename('  My Ring / #42! ', '06:05')).toBe('arcward-my-ring-42-06-05.png');
    expect(postcardFilename('!!!', '')).toBe('arcward-ring.png');
  });

  it('caps scaled postcard dimensions at MAX_POSTCARD_DIM_PX while preserving aspect ratio', () => {
    expect(computePostcardSize(1280, 720, 1)).toEqual({
      width: 1280,
      height: 720,
      appliedScale: 1,
    });
    expect(computePostcardSize(1280, 720, 2)).toEqual({
      width: 2560,
      height: 1440,
      appliedScale: 2,
    });
    const capped = computePostcardSize(3840, 2160, 2);
    expect(capped.width).toBe(MAX_POSTCARD_DIM_PX);
    expect(capped.height).toBe(2304);
    expect(() => computePostcardSize(0, 720, 1)).toThrow(RangeError);
    expect(() => computePostcardSize(Number.POSITIVE_INFINITY, 720, 1)).toThrow(RangeError);
    expect(() => computePostcardSize(1280, Number.NaN, 1)).toThrow(RangeError);
    expect(computePostcardSize(1280, 720, 1, Number.NaN)).toEqual({
      width: 1280,
      height: 720,
      appliedScale: 1,
    });
    expect(computePostcardSize(1280, 720, 1, 0)).toEqual({
      width: 1280,
      height: 720,
      appliedScale: 1,
    });
  });

  it('builds PNG tEXt metadata for captioned and clean uncaptioned exports', () => {
    const caption = formatPostcardCaption({
      address: SAMPLE_ADDRESS,
      ringClass: 'great',
      dayFraction: (12 * 60 + 14) / (24 * 60),
      origin: 'https://arcward.app',
    });

    expect(buildPostcardPngMetadata({ caption })).toEqual({
      url: caption.fullUrl,
      source: caption.fullUrl,
      software: 'Arcward',
      title: 'amber-hollow',
      description: 'Great Ring · basne-gen · 12:14',
    });

    expect(
      buildPostcardPngMetadata({
        caption: null,
        embedUrl: 'https://arcward.app/r/amber-hollow/basne-gen',
      }),
    ).toEqual({
      url: 'https://arcward.app/r/amber-hollow/basne-gen',
      source: 'https://arcward.app/r/amber-hollow/basne-gen',
      software: 'Arcward',
    });

    expect(buildPostcardPngMetadata({ caption: null })).toBeNull();
  });

  it('covers 26/26 live world generators (prototype-safe + 27+ fallback), defaulted Option B 3L+3W strips, and scoped Clean View / mobile / forced-colors CSS', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(26);
    expect(listPostcardGeneratorIds().length).toBeGreaterThanOrEqual(26);
    for (const g of live) {
      expect(hasCuratedPostcardGenerator(g.id)).toBe(true);
      expect(formatPostcardGeneratorLabel(g.id).length).toBeGreaterThan(2);
    }
    expect(formatPostcardGeneratorLabel('bioluminescent-fjords-v1')).toBe('Bioluminescent Fjords');
    expect(formatPostcardGeneratorLabel('redwood-calderas-v1')).toBe('Redwood Calderas');
    expect(hasCuratedPostcardGenerator('constructor')).toBe(false);
    expect(hasCuratedPostcardGenerator('toString')).toBe(false);
    expect(hasCuratedPostcardGenerator('__proto__')).toBe(false);
    expect(formatPostcardGeneratorLabel('aurora-glaciers-v1')).toBe('Aurora Glaciers');

    // Defaulted oneill-banded-v1 -> 3 pairs (3L+3W), explicit bands: 1 -> 0 (Option A), open ring -> 0.
    const defaultedOneill = {
      ends: 'caps' as const,
      bands: undefined as unknown as number,
      circumferenceM: 24_000,
      generator: 'oneill-banded-v1',
    };
    expect(resolvePostcardOptionBBandPairs(defaultedOneill)).toBe(3);
    expect(resolvePostcardOptionBBandPairs({ ...defaultedOneill, bands: 1 })).toBe(0);
    expect(resolvePostcardOptionBBandPairs({ ends: 'caps', bands: 6 })).toBe(3);
    expect(resolvePostcardOptionBBandPairs({ ends: 'caps', bands: 3 })).toBe(3);
    expect(resolvePostcardOptionBBandPairs({ ends: 'rim', bands: 6 })).toBe(0);

    expect(resolvePostcardOptionBStripLabel(defaultedOneill, { ts0: 0, s: 1_000 })).toBe(
      'Land Strip 1/3',
    );
    expect(resolvePostcardOptionBStripLabel(defaultedOneill, { ts0: 0, s: 5_000 })).toBe(
      'Glass Window Strip 1/3',
    );
    expect(
      resolvePostcardOptionBStripLabel({ ...defaultedOneill, bands: 1 }, { ts0: 0, s: 5_000 }),
    ).toBe('');

    const customCaption = formatPostcardCaption({
      address: SAMPLE_ADDRESS,
      ringClass: 'orbital',
      generator: 'bioluminescent-fjords-v1',
      optionBStrip: 'Land Strip 1/3',
      dayFraction: 0.5,
      origin: 'https://arcward.app',
    });
    expect(customCaption.subtitle).toContain('Bioluminescent Fjords');
    expect(customCaption.subtitle).toContain('Land Strip 1/3');

    // Scoped CSS invariants: zero !important, 4-selector Clean View, monotonic 4-panel .aw-top-right
    // clearance (60 -> 108 -> 156 -> 204 -> 248px), post-base mobile 600px clamp, bottom yields, forced-colors.
    expect(POSTCARD_OVERLAY_CSS).not.toContain('!important');
    expect(POSTCARD_OVERLAY_CSS).toContain('html.aw-clean .aw-postcard-host');
    expect(POSTCARD_OVERLAY_CSS).toContain('body.aw-clean .aw-postcard-host');
    expect(POSTCARD_OVERLAY_CSS).toContain('.aw-clean .aw-postcard-host');
    expect(POSTCARD_OVERLAY_CSS).toContain('.aw-ui.aw-clean .aw-postcard-host');
    expect(POSTCARD_OVERLAY_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-postcard-host');
    expect(POSTCARD_OVERLAY_CSS).toContain('top: 60px;');
    expect(POSTCARD_OVERLAY_CSS).toContain(':where(body:has(.aw-p-help:not([hidden])))');
    expect(POSTCARD_OVERLAY_CSS).toContain(':where(body:has(.aw-p-options:not([hidden])))');
    expect(POSTCARD_OVERLAY_CSS).toContain(':where(body:has(.aw-p-tool-dock:not([hidden])))');
    expect(POSTCARD_OVERLAY_CSS).toContain('@media (max-width: 600px)');
    expect(POSTCARD_OVERLAY_CSS.indexOf('@media (max-width: 600px)')).toBeGreaterThan(
      POSTCARD_OVERLAY_CSS.indexOf('.aw-postcard-popover {'),
    );
    expect(POSTCARD_OVERLAY_CSS.indexOf('@media (max-width: 600px)')).toBeGreaterThan(
      POSTCARD_OVERLAY_CSS.indexOf('.aw-p-tool-dock'),
    );
    expect(POSTCARD_OVERLAY_CSS.indexOf('.aw-p-audio-captions')).toBeGreaterThan(
      POSTCARD_OVERLAY_CSS.indexOf('@media (max-width: 600px)'),
    );
    expect(POSTCARD_OVERLAY_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(POSTCARD_OVERLAY_CSS).toContain('@media (forced-colors: active)');
    expect(POSTCARD_OVERLAY_CSS).toContain('forced-color-adjust: auto');
  });

  it('enforces v2 Option B pair cap, overflow-safe ts0 wrap, strict http(s) origin & control-char stripping', async () => {
    const { MAX_POSTCARD_OPTION_B_PAIRS, formatPostcardUrl, wrapPostcardAbsS } = await import(
      './compose.ts'
    );
    const { embedPostcardPngMetadata, MAX_PNG_TEXT_VALUE_CHARS } = await import('./png-meta.ts');

    expect(resolvePostcardOptionBBandPairs({ ends: 'caps', bands: 1_000_000 })).toBe(
      MAX_POSTCARD_OPTION_B_PAIRS,
    );

    const wrappedHuge = wrapPostcardAbsS({ ts0: 1e305, s: 12 }, 24_576);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(24_576);

    const hugeStrip = resolvePostcardOptionBStripLabel(
      { ends: 'caps', bands: 6, circumferenceM: 24_576 },
      { ts0: 1e305, s: 12 },
    );
    expect(hugeStrip).toMatch(/^(Land|Glass Window) Strip [1-3]\/3$/);

    // Non-http(s) origins fall back to relative path instead of minting javascript:/file: URLs.
    const jsUrl = formatPostcardUrl(
      { ring: 'amber-hollow', overrides: {}, flags: [] },
      'javascript://evil.example',
    );
    expect(jsUrl.fullUrl.startsWith('/r/amber-hollow')).toBe(true);
    const fileUrl = formatPostcardUrl(
      { ring: 'amber-hollow', overrides: {}, flags: [] },
      'file:///etc/passwd',
    );
    expect(fileUrl.fullUrl.startsWith('/r/amber-hollow')).toBe(true);

    // Control chars are stripped from postcard caption fields.
    const cap = formatPostcardCaption({
      address: { ring: 'amber\r\n\u0007-hollow', sector: 'kalo\u001b', overrides: {}, flags: [] },
      ringClass: 'great',
      origin: 'https://arcward.app',
      optionBStrip: 'Land\u0007 Strip 1/3',
    });
    expect(cap.title).toBe('amber-hollow');
    expect(cap.subtitle).not.toContain('\u0007');
    expect(cap.subtitle).not.toContain('\u001b');

    // Array meta rejected cleanly and MAX_PNG_TEXT_VALUE_CHARS exported.
    expect(MAX_PNG_TEXT_VALUE_CHARS).toBe(2048);
    expect(() =>
      embedPostcardPngMetadata(
        new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        [] as unknown as { url: string },
      ),
    ).toThrow(RangeError);
  });
});

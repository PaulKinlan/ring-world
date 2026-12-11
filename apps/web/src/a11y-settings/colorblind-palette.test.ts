// Automated colour-blind separation (deuteranopia, protanopia, tritanopia), WCAG contrast,
// and non-colour shape/pattern/glyph redundancy regression tests (`docs/design/30-accessibility.md`, Refs #4857).
import { describe, expect, it } from 'vitest';
import { WAYPOINTS_CSS } from '../waypoints/ui.ts';
import { WEATHER_HUD_CSS } from '../weather/profiles.ts';
import {
  ATLAS_MARKER_PALETTE,
  auditPaletteColorblindSafety,
  buildSvgMarkerSpec,
  MINIMAP_PIN_PALETTE,
  MINIMAP_ZONE_PALETTE,
  perceptualColorDistance,
  simulateColorVision,
  WEATHER_SEVERITY_PALETTE,
  wcagContrastRatio,
} from './colorblind-palette.ts';

describe('colour-blind safe palettes & non-colour indicators (#4857)', () => {
  it('verifies every tactical minimap pin kind has a distinct SVG shape, WCAG graphical contrast, and CVD separation', () => {
    const pins = Object.values(MINIMAP_PIN_PALETTE);
    expect(pins).toHaveLength(4);
    expect(new Set(pins.map((p) => p.shape)).size).toBe(4);
    // Distinct from the circular player dot.
    expect(pins.every((p) => p.shape !== 'circle')).toBe(true);
    // Legacy #fb7185 (fauna rose) vs #34d399 (transit green) collapsed under deuteranopia (< 0.06).
    expect(perceptualColorDistance('#fb7185', '#34d399', 'deuteranopia')).toBeLessThan(0.06);
    expect(
      perceptualColorDistance(
        MINIMAP_PIN_PALETTE.fauna.hex,
        MINIMAP_PIN_PALETTE.transit.hex,
        'deuteranopia',
      ),
    ).toBeGreaterThan(0.18);
    const failures = auditPaletteColorblindSafety(pins, '#080e16', {
      minContrast: 3.0,
      minCvdDistance: 0.055,
    });
    expect(failures).toEqual([]);
  });

  it('verifies orbital day / terminator / night segments have distinct dash/width patterns and strong CVD luminance separation', () => {
    const zones = Object.values(MINIMAP_ZONE_PALETTE);
    expect(zones).toHaveLength(3);
    expect(new Set(zones.map((z) => z.pattern)).size).toBe(3);
    expect(MINIMAP_ZONE_PALETTE.terminator.dashArray).not.toBe('none');
    expect(MINIMAP_ZONE_PALETTE.day.strokeWidth).toBeGreaterThan(
      MINIMAP_ZONE_PALETTE.night.strokeWidth,
    );
    // Night is a dark backdrop band (contrast checked on bright daylight + twilight bands).
    expect(wcagContrastRatio(MINIMAP_ZONE_PALETTE.day.hex, '#080e16')).toBeGreaterThanOrEqual(4.5);
    expect(
      wcagContrastRatio(MINIMAP_ZONE_PALETTE.terminator.hex, '#080e16'),
    ).toBeGreaterThanOrEqual(4.5);
    for (const mode of ['normal', 'deuteranopia', 'protanopia', 'tritanopia'] as const) {
      expect(
        perceptualColorDistance(MINIMAP_ZONE_PALETTE.day.hex, MINIMAP_ZONE_PALETTE.night.hex, mode),
      ).toBeGreaterThan(0.3);
      expect(
        perceptualColorDistance(
          MINIMAP_ZONE_PALETTE.terminator.hex,
          MINIMAP_ZONE_PALETTE.night.hex,
          mode,
        ),
      ).toBeGreaterThan(0.25);
    }
  });

  it('verifies Ring Atlas map markers have 4 unique shapes and improve deuteranopia separation over legacy mint-vs-pink circles', () => {
    const markers = Object.values(ATLAS_MARKER_PALETTE);
    expect(markers).toHaveLength(4);
    expect(new Set(markers.map((m) => m.shape)).size).toBe(4);

    // Upgraded Okabe-Ito sky-blue square (#56b4e9) vs orange triangle (#e69f00) beats legacy
    // mint (#a7f3d0) vs pink (#f472b6) under deuteranopia (0.2712 vs 0.1776) and stays > 0.21 across all CVDs:
    const legacyDeut = perceptualColorDistance('#a7f3d0', '#f472b6', 'deuteranopia');
    const upgradedDeut = perceptualColorDistance(
      ATLAS_MARKER_PALETTE.stripLandmark.hex,
      ATLAS_MARKER_PALETTE.featureLandmark.hex,
      'deuteranopia',
    );
    expect(upgradedDeut).toBeGreaterThan(legacyDeut + 0.08);
    for (const mode of ['normal', 'deuteranopia', 'protanopia', 'tritanopia'] as const) {
      expect(
        perceptualColorDistance(
          ATLAS_MARKER_PALETTE.stripLandmark.hex,
          ATLAS_MARKER_PALETTE.featureLandmark.hex,
          mode,
        ),
      ).toBeGreaterThan(0.21);
    }

    const failures = auditPaletteColorblindSafety(markers, '#0c121a', {
      minContrast: 3.0,
      minCvdDistance: 0.055,
    });
    expect(failures).toEqual([]);
  });

  it('verifies Weather severity badges pass WCAG AA text contrast, CVD separation, and CSS shape/border redundancy', () => {
    const severities = Object.values(WEATHER_SEVERITY_PALETTE);
    expect(severities).toHaveLength(3);
    expect(new Set(severities.map((s) => s.pattern)).size).toBe(3);
    expect(new Set(severities.map((s) => s.glyph)).size).toBe(3);

    // Legacy #7ef2a6 (calm green) vs #ffd07b (watch amber) collapsed closely under deuteranopia & protanopia:
    expect(perceptualColorDistance('#7ef2a6', '#ffd07b', 'deuteranopia')).toBeLessThan(0.09);

    const failures = auditPaletteColorblindSafety(severities, '#0a1420', {
      minContrast: 4.5,
      minCvdDistance: 0.075,
    });
    expect(failures).toEqual([]);

    // Live WEATHER_HUD_CSS embeds the non-colour geometric prefix icons and distinct border styles.
    expect(WEATHER_HUD_CSS).toContain("content: '●';");
    expect(WEATHER_HUD_CSS).toContain("content: '▲';");
    expect(WEATHER_HUD_CSS).toContain("content: '◆';");
    expect(WEATHER_HUD_CSS).toContain('border: 1px dashed');
    expect(WEATHER_HUD_CSS).toContain('border: 2px double');
  });

  it('verifies Waypoints compass & drawer CSS include non-colour border and locked-row prefix indicators', () => {
    expect(WAYPOINTS_CSS).toContain('border: 1px dashed');
    expect(WAYPOINTS_CSS).toContain("content: '▶ ';");
  });

  it('builds valid SVG marker geometry for all 5 shapes and rejects audit regressions cleanly', () => {
    expect(buildSvgMarkerSpec('circle', 10, 20, 4)).toEqual({
      tag: 'circle',
      attrs: { cx: '10', cy: '20', r: '4' },
    });
    expect(buildSvgMarkerSpec('square', 10, 20, 4).tag).toBe('rect');
    expect(buildSvgMarkerSpec('diamond', 10, 20, 4).tag).toBe('polygon');
    expect(buildSvgMarkerSpec('triangle', 10, 20, 4).tag).toBe('polygon');
    const cross = buildSvgMarkerSpec('cross', 10, 20, 4);
    expect(cross.tag).toBe('path');
    expect(String(cross.attrs.d)).toContain('Z');

    // Non-finite inputs fall back safely without NaN coordinates.
    const safe = buildSvgMarkerSpec('diamond', Number.NaN, Number.POSITIVE_INFINITY, -2);
    expect(String(safe.attrs.points)).not.toContain('NaN');

    // Simulator maps achromatopsia to equal RGB channels.
    const gray = simulateColorVision('#56b4e9', 'achromatopsia');
    expect(gray.r).toBe(gray.g);
    expect(gray.g).toBe(gray.b);

    // Audit flags duplicate shapes & poor contrast.
    const bad = auditPaletteColorblindSafety(
      [
        { id: 'a', hex: '#222222', label: 'A', glyph: '●', shape: 'circle' },
        { id: 'b', hex: '#252525', label: 'B', glyph: '●', shape: 'circle' },
      ],
      '#0c121a',
    );
    expect(bad.some((f) => f.kind === 'contrast')).toBe(true);
    expect(bad.some((f) => f.kind === 'duplicate-indicator')).toBe(true);
    expect(bad.some((f) => f.kind === 'cvd-separation')).toBe(true);
  });

  it('keeps 0 B cold-boot static imports across bare / entry files (#4765)', () => {
    const coldFiles = import.meta.glob<string>(
      ['../main.ts', '../app.ts', '../skeleton/wire.ts', '../flags/*.ts', '!../flags/*.test.ts'],
      { eager: true, query: '?raw', import: 'default' },
    );
    expect(Object.keys(coldFiles).length).toBeGreaterThan(20);
    for (const [file, src] of Object.entries(coldFiles)) {
      expect(src, `${file} must not eagerly import colorblind-palette.ts`).not.toContain(
        'colorblind-palette',
      );
    }
  });
});

import { describe, expect, it } from 'vitest';
import { WORLD_LAB_CSS } from './panel.ts';
import {
  buildWorldLabUrl,
  computeCylinderPhysicsReadout,
  formatCylinderPhysicsReadout,
  normalizeWorldLabDetail,
  parseWorldLabSelectionFromHref,
  WORLD_LAB_DEFAULT_GENERATORS,
  WORLD_LAB_PRESETS,
} from './types.ts';

describe('world-lab URL builder, parser, and a11y CSS', () => {
  it('builds shareable URLs preserving /r/ and /w/ paths, quality, hash, and oneill-cylinder flag', () => {
    // Switching from Open Ring (/r/) -> Island Three Option A
    const islandA = buildWorldLabUrl(
      'https://arcward.app/r/solace-band/ko-ra?q=high&flags=world-lab#v1',
      {
        preset: 'island-three',
        ends: 'caps',
        bands: 1,
        generator: 'oneill-habitat-v1',
      },
    );
    expect(islandA).toBe(
      '/r/solace-band?q=high&ends=caps&bands=1&gen=oneill-habitat-v1&radius=3200&width=32000&flags=world-lab%2Coneill-cylinder#v1',
    );

    // Switching /w/ shared world -> Rama Option B (bands=6, oneill-banded-v1)
    const ramaB = buildWorldLabUrl(
      'https://arcward.app/w/amber-hollow?flags=world-lab,no-oneill-cylinder',
      {
        preset: 'rama',
        ends: 'caps',
        bands: 6,
        generator: 'oneill-banded-v1',
      },
    );
    expect(ramaB).toBe(
      '/w/amber-hollow?ends=caps&bands=6&gen=oneill-banded-v1&radius=8000&width=50000&flags=world-lab%2Coneill-cylinder',
    );

    // Switching back to Open Ring strips cylinder params & oneill-cylinder flag cleanly
    const backToRing = buildWorldLabUrl(`https://arcward.app${ramaB}`, {
      preset: 'open-ring',
      ends: 'rim',
      bands: 1,
      generator: 'ring-v1',
    });
    expect(backToRing).toBe('/w/amber-hollow?flags=world-lab');
  });

  it('round-trips selection from href and normalizes malformed details safely', () => {
    expect(
      parseWorldLabSelectionFromHref(
        'https://arcward.app/r/amber?ends=caps&bands=6&gen=oneill-banded-v1&radius=8000&width=50000',
      ),
    ).toEqual({
      preset: 'rama',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });

    expect(parseWorldLabSelectionFromHref('https://arcward.app/r/amber')).toEqual({
      preset: 'open-ring',
      ends: 'rim',
      bands: 1,
      generator: 'ring-v1',
    });

    // Island Three Banded (3+3 windows) round-trip + all 4 presets & 5 generators
    expect(WORLD_LAB_PRESETS.map((p) => p.id)).toEqual([
      'open-ring',
      'island-three',
      'island-three-banded',
      'rama',
    ]);
    expect(WORLD_LAB_DEFAULT_GENERATORS.map((g) => g.id)).toEqual([
      'ring-v1',
      'oneill-habitat-v1',
      'oneill-banded-v1',
      'archipelago-v1',
      'canyon-rift-v1',
    ]);
    const bandedUrl = buildWorldLabUrl('https://arcward.app/r/amber?flags=world-lab', {
      preset: 'island-three-banded',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });
    expect(bandedUrl).toBe(
      '/r/amber?ends=caps&bands=6&gen=oneill-banded-v1&radius=3200&width=32000&flags=world-lab%2Coneill-cylinder',
    );
    expect(parseWorldLabSelectionFromHref(`https://arcward.app${bandedUrl}`)).toEqual({
      preset: 'island-three-banded',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });

    // Open Ring with pluggable generator (archipelago-v1 / canyon-rift-v1)
    expect(
      buildWorldLabUrl('https://arcward.app/r/amber?flags=world-lab', {
        preset: 'open-ring',
        ends: 'rim',
        bands: 1,
        generator: 'archipelago-v1',
      }),
    ).toBe('/r/amber?gen=archipelago-v1&flags=world-lab');

    const norm = normalizeWorldLabDetail({
      active: true,
      currentHref: '/r/amber',
      selection: { preset: 'island-three', ends: 'caps', bands: 6, generator: 'custom-gen-2' },
      generators: [
        { id: 'custom-gen-2', label: 'Custom Gen 2', description: 'Experimental' },
        { id: 'BAD ID!', label: 'Rejected' },
      ],
    });
    expect(norm.active).toBe(true);
    expect(norm.selection).toEqual({
      preset: 'island-three',
      ends: 'caps',
      bands: 6,
      generator: 'custom-gen-2',
    });
    expect(norm.generators).toHaveLength(1);
  });

  it('computes authentic cylinder rotational physics readout and returns null for open rings', () => {
    expect(
      computeCylinderPhysicsReadout({
        preset: 'open-ring',
        ends: 'rim',
        bands: 1,
        generator: 'ring-v1',
      }),
    ).toBeNull();

    const island = computeCylinderPhysicsReadout({
      preset: 'island-three-banded',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });
    expect(island).not.toBeNull();
    expect(island?.gravityG).toBeCloseTo(1.0, 5);
    expect(island?.diameterM).toBe(6_400);
    expect(island?.zeroGAltitudeM).toBe(3_200);
    expect(island?.rimSpinMps).toBeCloseTo(Math.sqrt(9.80665 * 3_200), 3);
    expect(island?.rotationS).toBeCloseTo((2 * Math.PI * 3_200) / (island?.rimSpinMps ?? 1), 3);

    if (!island) throw new Error('expected cylinder physics readout');
    const fmt = formatCylinderPhysicsReadout(island);
    expect(fmt.gravity).toBe('1.00 g');
    expect(fmt.diameter).toBe('6.4 km');
    expect(fmt.zeroGAltitude).toBe('3.20 km');

    const rama = computeCylinderPhysicsReadout({
      preset: 'rama',
      ends: 'caps',
      bands: 1,
      generator: 'oneill-habitat-v1',
    });
    expect(rama?.gravityG).toBeCloseTo(0.7, 5);
    expect(rama?.diameterM).toBe(16_000);
    expect(rama?.zeroGAltitudeM).toBe(8_000);

    // Matching live RingSpec physics overrides preset approximations.
    const live = computeCylinderPhysicsReadout(
      { preset: 'island-three', ends: 'caps', bands: 1, generator: 'oneill-habitat-v1' },
      {
        ends: 'caps',
        radiusM: 3_259.5,
        widthM: 32_000,
        gravityG: 1.0,
        spinMps: 178.8,
        rotationS: 114.5,
      },
    );
    expect(live?.radiusM).toBeCloseTo(3_259.5, 2);
    expect(live?.rimSpinMps).toBeCloseTo(178.8, 2);
    expect(live?.rotationS).toBeCloseTo(114.5, 2);
  });

  it('includes focus-visible, prefers-reduced-motion without !important, Clean View, and forced-colors CSS rules', () => {
    expect(WORLD_LAB_CSS).toContain(':focus-visible');
    expect(WORLD_LAB_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(WORLD_LAB_CSS).not.toContain('!important');
    expect(WORLD_LAB_CSS).toContain('@media (forced-colors: active)');
    expect(WORLD_LAB_CSS).toContain('html.aw-clean .aw-panel.aw-p-world-lab');
    expect(WORLD_LAB_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-world-lab');
    expect(WORLD_LAB_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-world-lab');
    expect(WORLD_LAB_CSS).toContain('forced-color-adjust: auto');
  });
});

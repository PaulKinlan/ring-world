import { describe, expect, it } from 'vitest';
import { WORLD_LAB_CSS } from './panel.ts';
import {
  buildWorldLabUrl,
  normalizeWorldLabDetail,
  parseWorldLabSelectionFromHref,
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

  it('includes focus-visible, prefers-reduced-motion, Clean View, and forced-colors CSS rules', () => {
    expect(WORLD_LAB_CSS).toContain(':focus-visible');
    expect(WORLD_LAB_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(WORLD_LAB_CSS).toContain('@media (forced-colors: active)');
    expect(WORLD_LAB_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-world-lab');
    expect(WORLD_LAB_CSS).toContain('forced-color-adjust: auto');
  });
});

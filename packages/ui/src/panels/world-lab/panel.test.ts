import { describe, expect, it } from 'vitest';
import { WORLD_LAB_CSS } from './panel.ts';
import {
  buildWorldLabUrl,
  computeCylinderPhysicsReadout,
  extractWorldSeedFromHref,
  formatCylinderPhysicsReadout,
  normalizeWorldLabDetail,
  parseWorldLabSelectionFromHref,
  rollWorldLabSeed,
  sanitizeWorldSeedSlug,
  WORLD_LAB_DEFAULT_GENERATORS,
  WORLD_LAB_PRESETS,
  WORLD_LAB_SHOWCASE_CARDS,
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

    // Island Three Banded (3+3 windows) round-trip + all 4 presets, 9 showcase cards & 11 generators with categories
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
      'alpine-fjord-v1',
      'terraced-garden-v1',
      'volcanic-caldera-v1',
      'coral-atoll-v1',
      'desert-dunes-v1',
      'glacial-icecap-v1',
    ]);
    expect(WORLD_LAB_DEFAULT_GENERATORS.map((g) => g.category)).toEqual([
      'Classic',
      "O'Neill Habitat",
      "O'Neill Habitat",
      'Biomes',
      'Biomes',
      'Biomes',
      'Biomes',
      'Biomes',
      'Biomes',
      'Biomes',
      'Biomes',
    ]);
    expect(WORLD_LAB_SHOWCASE_CARDS).toHaveLength(9);
    expect(WORLD_LAB_SHOWCASE_CARDS.map((c) => c.generator)).toContain('volcanic-caldera-v1');
    expect(WORLD_LAB_SHOWCASE_CARDS.map((c) => c.generator)).toContain('coral-atoll-v1');
    expect(WORLD_LAB_SHOWCASE_CARDS.map((c) => c.generator)).toContain('desert-dunes-v1');
    expect(WORLD_LAB_SHOWCASE_CARDS.map((c) => c.generator)).toContain('glacial-icecap-v1');

    // Seed sanitizer, extractor, deterministic roller & URL rewriting preserving /r/ vs /w/
    expect(sanitizeWorldSeedSlug('  Solaris_Dune!!  ')).toBe('solaris-dune');
    expect(sanitizeWorldSeedSlug('!!!')).toBeUndefined();
    expect(
      extractWorldSeedFromHref('https://arcward.app/w/brightwater/ko-ra?flags=world-lab'),
    ).toBe('brightwater');
    const r1 = rollWorldLabSeed('amber-hollow', 1);
    const r2 = rollWorldLabSeed(r1, 2);
    expect(r1).toMatch(/^[a-z]+-[a-z]+$/);
    expect(r1).not.toBe('amber-hollow');
    expect(r2).not.toBe(r1);
    expect(
      buildWorldLabUrl('https://arcward.app/w/brightwater/ko-ra?flags=world-lab', {
        preset: 'open-ring',
        ends: 'rim',
        bands: 1,
        generator: 'desert-dunes-v1',
        seed: 'solaris-dune',
        livingExplore: true,
      }),
    ).toBe('/w/solaris-dune?gen=desert-dunes-v1&flags=world-lab%2Cliving-explore');

    // Launch with Living Explore appends `living-explore` alongside `world-lab` & `oneill-cylinder`
    const livingBandedUrl = buildWorldLabUrl('https://arcward.app/r/amber?flags=world-lab', {
      preset: 'island-three-banded',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      livingExplore: true,
    });
    expect(livingBandedUrl).toBe(
      '/r/amber?ends=caps&bands=6&gen=oneill-banded-v1&radius=3200&width=32000&flags=world-lab%2Coneill-cylinder%2Cliving-explore',
    );
    expect(
      buildWorldLabUrl('https://arcward.app/r/amber?flags=world-lab,living-explore', {
        preset: 'open-ring',
        ends: 'rim',
        bands: 1,
        generator: 'alpine-fjord-v1',
        livingExplore: false,
      }),
    ).toBe('/r/amber?gen=alpine-fjord-v1&flags=world-lab');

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

    // Open Ring with pluggable generator (archipelago-v1 / canyon-rift-v1 / terraced-garden-v1)
    expect(
      buildWorldLabUrl('https://arcward.app/r/amber?flags=world-lab', {
        preset: 'open-ring',
        ends: 'rim',
        bands: 1,
        generator: 'terraced-garden-v1',
        livingExplore: true,
      }),
    ).toBe('/r/amber?gen=terraced-garden-v1&flags=world-lab%2Cliving-explore');

    const norm = normalizeWorldLabDetail({
      active: true,
      currentHref: '/r/amber',
      selection: { preset: 'island-three', ends: 'caps', bands: 6, generator: 'custom-gen-2' },
      generators: [
        {
          id: 'custom-gen-2',
          label: 'Custom Gen 2',
          description: 'Experimental',
          category: 'Biomes',
        },
        { id: 'BAD ID!', label: 'Rejected' },
      ],
    });
    expect(norm.active).toBe(true);
    expect(norm.selection).toEqual({
      preset: 'island-three',
      ends: 'caps',
      bands: 6,
      generator: 'custom-gen-2',
      livingExplore: true,
    });
    expect(norm.generators).toHaveLength(1);
    expect(norm.generators?.[0]?.category).toBe('Biomes');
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

    // Regression (#2744): `@media (forced-colors: active)` must use system colors only —
    // zero stray dark hex/rgb rules and zero duplicated layout blocks (.aw-worldlab-gen-head).
    const fcStart = WORLD_LAB_CSS.indexOf('@media (forced-colors: active)');
    expect(fcStart).toBeGreaterThan(-1);
    const beforeFc = WORLD_LAB_CSS.slice(0, fcStart);
    const fcBlock = WORLD_LAB_CSS.slice(fcStart);
    expect(beforeFc).toContain('.aw-worldlab-gen-head');
    expect(beforeFc).toContain('.aw-worldlab-cat-badge');
    expect(fcBlock).not.toContain('.aw-worldlab-gen-head');
    expect(fcBlock).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(fcBlock).not.toMatch(/\brgba?\s*\(/i);
    expect(fcBlock).toContain('.aw-worldlab-cat-badge');
    expect(fcBlock).toContain('.aw-worldlab-seed-input');
    expect(fcBlock).toContain('.aw-worldlab-secondary');
    expect(fcBlock).toContain('.aw-worldlab-switch-badge');
    expect(fcBlock).toContain('.aw-worldlab-showcase-tag');
    expect(fcBlock).toContain('.aw-ui button.aw-worldlab-showcase,');
    expect(fcBlock).toContain('button.aw-worldlab-showcase,');
    expect(fcBlock).toContain('CanvasText');
    expect(fcBlock).toContain('.aw-worldlab-select');
    expect(fcBlock).toContain('FieldText');
  });
});

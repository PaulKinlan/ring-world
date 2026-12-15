import { describe, expect, it } from 'vitest';
import { WORLD_LAB_CSS } from './panel.ts';
import {
  buildShowcaseCardUrl,
  buildWorldLabUrl,
  computeCylinderPhysicsReadout,
  extractWorldSeedFromHref,
  filterWorldLabShowcaseCards,
  formatCylinderPhysicsReadout,
  MAX_WORLD_LAB_GENERATORS,
  normalizeWorldLabDetail,
  parseWorldLabSelectionFromHref,
  presetById,
  rollWorldLabSeed,
  sanitizeWorldSeedSlug,
  WORLD_LAB_DEFAULT_GENERATORS,
  WORLD_LAB_PRESETS,
  WORLD_LAB_SHOWCASE_CARDS,
  WORLD_LAB_SHOWCASE_CATEGORIES,
} from './types.ts';

describe('world-lab URL builder, parser, and a11y CSS', () => {
  it('builds shareable URLs preserving /r/ and /w/ paths, quality, hash, and oneill-cylinder flag', () => {
    // Switching from Open Ring (/r/) -> Closed Cylinder Option A
    const closedA = buildWorldLabUrl(
      'https://arcward.app/r/solace-band/ko-ra?q=high&flags=world-lab#v1',
      {
        preset: 'closed-cylinder',
        ends: 'caps',
        bands: 1,
        generator: 'oneill-habitat-v1',
      },
    );
    expect(closedA).toBe(
      '/r/solace-band?q=high&ends=caps&bands=1&gen=oneill-habitat-v1&radius=3200&width=32000&flags=world-lab%2Coneill-cylinder#v1',
    );

    // Switching /w/ shared world -> Deep Cylinder Option B (bands=6, oneill-banded-v1)
    const deepB = buildWorldLabUrl(
      'https://arcward.app/w/amber-hollow?flags=world-lab,no-oneill-cylinder',
      {
        preset: 'deep-cylinder',
        ends: 'caps',
        bands: 6,
        generator: 'oneill-banded-v1',
      },
    );
    expect(deepB).toBe(
      '/w/amber-hollow?ends=caps&bands=6&gen=oneill-banded-v1&radius=8000&width=50000&flags=world-lab%2Coneill-cylinder',
    );

    // Switching back to Open Ring strips cylinder params & oneill-cylinder flag cleanly
    const backToRing = buildWorldLabUrl(`https://arcward.app${deepB}`, {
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
      preset: 'deep-cylinder',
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

    // Banded Cylinder (3+3 windows) round-trip + all 4 presets, 26 showcase cards, 6 category filters & 26 generators
    expect(WORLD_LAB_PRESETS.map((p) => p.id)).toEqual([
      'open-ring',
      'closed-cylinder',
      'banded-cylinder',
      'deep-cylinder',
    ]);
    // Legacy preset aliases resolve cleanly to neutral canonical presets.
    expect(presetById('island-three').id).toBe('closed-cylinder');
    expect(presetById('island-three-banded').id).toBe('banded-cylinder');
    expect(presetById('rama').id).toBe('deep-cylinder');
    expect(WORLD_LAB_DEFAULT_GENERATORS.length).toBeGreaterThanOrEqual(26);
    expect(WORLD_LAB_DEFAULT_GENERATORS.map((g) => g.id)).toEqual(
      expect.arrayContaining([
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
        'karst-towers-v1',
        'braided-delta-v1',
        'fist-of-god-v1',
        'mesa-buttes-v1',
        'basalt-columns-v1',
        'salt-flats-v1',
        'cloud-forest-v1',
        'badlands-hoodoos-v1',
        'glacial-lagoons-v1',
        'sea-stacks-v1',
        'limestone-cenotes-v1',
        'mangrove-deltas-v1',
        'obsidian-steppes-v1',
        'bioluminescent-fjords-v1',
        'redwood-calderas-v1',
      ]),
    );
    expect(
      WORLD_LAB_DEFAULT_GENERATORS.every(
        (g) =>
          g.category === 'Classic' || g.category === "O'Neill Habitat" || g.category === 'Biomes',
      ),
    ).toBe(true);
    expect(WORLD_LAB_SHOWCASE_CARDS.length).toBeGreaterThanOrEqual(26);
    expect(WORLD_LAB_SHOWCASE_CARDS).toHaveLength(WORLD_LAB_DEFAULT_GENERATORS.length);
    // 1:1 showcase parity across all 26 built-in generators.
    expect(new Set(WORLD_LAB_SHOWCASE_CARDS.map((c) => c.generator))).toEqual(
      new Set(WORLD_LAB_DEFAULT_GENERATORS.map((g) => g.id)),
    );
    for (const card of WORLD_LAB_SHOWCASE_CARDS) {
      expect(card.pairingFlags?.length ?? 0).toBeGreaterThanOrEqual(2);
    }

    // Showcase Category Filter partitions all 24 showcase cards cleanly across the 5 specific categories (6 chips total).
    expect(WORLD_LAB_SHOWCASE_CATEGORIES.map((c) => c.id)).toEqual([
      'all',
      'habitats',
      'oceans-ice',
      'peaks-canyons',
      'arid-volcanic',
      'lush-wetlands',
    ]);
    expect(filterWorldLabShowcaseCards('all')).toHaveLength(WORLD_LAB_SHOWCASE_CARDS.length);
    expect(filterWorldLabShowcaseCards('habitats').map((c) => c.id)).toEqual([
      'classic-ringworld',
      'banded-cylinder',
      'deep-cylinder-interior',
    ]);
    expect(filterWorldLabShowcaseCards('oceans-ice').map((c) => c.id)).toEqual([
      'volcanic-archipelago',
      'emerald-coral-atolls',
      'polar-icecap',
      'basalt-columns',
      'iceberg-glacial-lagoons',
      'sea-stack-headlands',
      'bioluminescent-fjords',
    ]);
    expect(filterWorldLabShowcaseCards('peaks-canyons').map((c) => c.id)).toEqual([
      'glaciated-fjords',
      'red-rock-canyons',
      'karst-spires',
      'fist-of-god',
      'mesa-buttes',
    ]);
    expect(filterWorldLabShowcaseCards('arid-volcanic').map((c) => c.id)).toEqual([
      'volcanic-calderas',
      'golden-dune-ergs',
      'salar-salt-flats',
      'painted-badlands-hoodoos',
      'obsidian-basalt-steppes',
    ]);
    expect(filterWorldLabShowcaseCards('lush-wetlands').map((c) => c.id)).toEqual([
      'terraced-canals',
      'braided-delta',
      'tepui-cloud-forest',
      'turquoise-cenotes',
      'tidal-mangrove-deltas',
      'redwood-mist-calderas',
    ]);

    // Case-insensitive Showcase Searchbox filtering composes cleanly with category filters and pairing flags.
    expect(filterWorldLabShowcaseCards('all', 'FIST').map((c) => c.id)).toEqual(['fist-of-god']);
    expect(filterWorldLabShowcaseCards('all', 'basalt-columns-v1').map((c) => c.id)).toEqual([
      'basalt-columns',
    ]);
    expect(filterWorldLabShowcaseCards('all', 'salt-mirage').map((c) => c.id)).toEqual([
      'salar-salt-flats',
    ]);
    expect(filterWorldLabShowcaseCards('all', 'glacier-calving').map((c) => c.id)).toEqual([
      'iceberg-glacial-lagoons',
    ]);
    expect(filterWorldLabShowcaseCards('arid-volcanic', 'hoodoo').map((c) => c.id)).toEqual([
      'painted-badlands-hoodoos',
    ]);
    expect(filterWorldLabShowcaseCards('oceans-ice', 'cliff-spray').map((c) => c.id)).toEqual([
      'basalt-columns',
      'sea-stack-headlands',
    ]);
    expect(filterWorldLabShowcaseCards('oceans-ice', 'kelp-forest').map((c) => c.id)).toEqual([
      'sea-stack-headlands',
    ]);
    expect(filterWorldLabShowcaseCards('oceans-ice', 'reef-shoals').map((c) => c.id)).toEqual([
      'emerald-coral-atolls',
    ]);
    expect(filterWorldLabShowcaseCards('lush-wetlands', 'lagoon-shafts').map((c) => c.id)).toEqual([
      'turquoise-cenotes',
    ]);
    expect(
      filterWorldLabShowcaseCards('lush-wetlands', 'river-dragonflies').map((c) => c.id),
    ).toEqual(['tidal-mangrove-deltas']);
    expect(filterWorldLabShowcaseCards('arid-volcanic', 'caldera-glow').map((c) => c.id)).toEqual([
      'obsidian-basalt-steppes',
    ]);
    expect(filterWorldLabShowcaseCards('oceans-ice', 'sea-phosphor').map((c) => c.id)).toEqual([
      'volcanic-archipelago',
      'bioluminescent-fjords',
    ]);
    expect(filterWorldLabShowcaseCards('lush-wetlands', 'redwood').map((c) => c.id)).toEqual([
      'redwood-mist-calderas',
    ]);
    expect(filterWorldLabShowcaseCards('peaks-canyons', 'mesa').map((c) => c.id)).toEqual([
      'mesa-buttes',
    ]);
    expect(filterWorldLabShowcaseCards('oceans-ice', 'mesa')).toHaveLength(0);

    // Per-card shareable launch URL builder preserves seed, livingExplore & optional pairingFlags cleanly.
    const fistCard = WORLD_LAB_SHOWCASE_CARDS.find((c) => c.id === 'fist-of-god');
    if (!fistCard) throw new Error('expected fist-of-god showcase card');
    expect(
      buildShowcaseCardUrl('https://arcward.app/w/brightwater?flags=world-lab', fistCard, {
        seed: 'solaris-spire',
        livingExplore: true,
      }),
    ).toBe('/w/solaris-spire?gen=fist-of-god-v1&flags=world-lab%2Cliving-explore');
    expect(
      buildShowcaseCardUrl('https://arcward.app/r/amber?flags=world-lab', fistCard, {
        livingExplore: false,
      }),
    ).toBe('/r/amber?gen=fist-of-god-v1&flags=world-lab');
    expect(
      buildShowcaseCardUrl('https://arcward.app/r/amber?flags=world-lab', fistCard, {
        livingExplore: false,
        includePairings: true,
      }),
    ).toContain('subsun-glitter');

    const mangroveCard = WORLD_LAB_SHOWCASE_CARDS.find((c) => c.id === 'tidal-mangrove-deltas');
    if (!mangroveCard) throw new Error('expected tidal-mangrove-deltas showcase card');
    expect(
      buildShowcaseCardUrl('https://arcward.app/r/amber?flags=world-lab', mangroveCard, {
        livingExplore: true,
        includePairings: true,
      }),
    ).toBe(
      '/r/amber?gen=mangrove-deltas-v1&flags=world-lab%2Cliving-explore%2Criver-dragonflies%2Ccanopy-mist%2Cmeadow-fireflies',
    );
    const fjordCard = WORLD_LAB_SHOWCASE_CARDS.find((c) => c.id === 'bioluminescent-fjords');
    if (!fjordCard) throw new Error('expected bioluminescent-fjords showcase card');
    expect(
      buildShowcaseCardUrl('https://arcward.app/r/amber?flags=world-lab', fjordCard, {
        livingExplore: true,
        includePairings: true,
      }),
    ).toBe(
      '/r/amber?gen=bioluminescent-fjords-v1&flags=world-lab%2Cliving-explore%2Csea-phosphor%2Cvalley-mist',
    );
    const redwoodCard = WORLD_LAB_SHOWCASE_CARDS.find((c) => c.id === 'redwood-mist-calderas');
    if (!redwoodCard) throw new Error('expected redwood-mist-calderas showcase card');
    expect(
      buildShowcaseCardUrl('https://arcward.app/r/amber?flags=world-lab', redwoodCard, {
        livingExplore: true,
        includePairings: true,
      }),
    ).toBe(
      '/r/amber?gen=redwood-calderas-v1&flags=world-lab%2Cliving-explore%2Ccanopy-mist%2Cvalley-mist%2Cmeadow-fireflies',
    );

    // Top-layer dialog must not shrink for underlying canvas-layer captions/toasts/pills.
    expect(WORLD_LAB_CSS).not.toContain('!important');
    expect(WORLD_LAB_CSS).not.toContain('calc(100dvh - 180px)');
    expect(WORLD_LAB_CSS).not.toContain('calc(100dvh - 240px)');

    // Launch URLs for karst-towers-v1 & braided-delta-v1 with Living Explore ON vs OFF.
    expect(
      buildWorldLabUrl('https://arcward.app/r/amber?flags=world-lab', {
        preset: 'open-ring',
        ends: 'rim',
        bands: 1,
        generator: 'karst-towers-v1',
        livingExplore: true,
      }),
    ).toBe('/r/amber?gen=karst-towers-v1&flags=world-lab%2Cliving-explore');
    expect(
      buildWorldLabUrl('https://arcward.app/r/amber?flags=world-lab', {
        preset: 'open-ring',
        ends: 'rim',
        bands: 1,
        generator: 'braided-delta-v1',
        livingExplore: false,
      }),
    ).toBe('/r/amber?gen=braided-delta-v1&flags=world-lab');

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
      preset: 'banded-cylinder',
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
      preset: 'banded-cylinder',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });
    expect(bandedUrl).toBe(
      '/r/amber?ends=caps&bands=6&gen=oneill-banded-v1&radius=3200&width=32000&flags=world-lab%2Coneill-cylinder',
    );
    expect(parseWorldLabSelectionFromHref(`https://arcward.app${bandedUrl}`)).toEqual({
      preset: 'banded-cylinder',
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
      preset: 'closed-cylinder',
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

    const banded = computeCylinderPhysicsReadout({
      preset: 'banded-cylinder',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });
    expect(banded).not.toBeNull();
    expect(banded?.gravityG).toBeCloseTo(1.0, 5);
    expect(banded?.diameterM).toBe(6_400);
    expect(banded?.zeroGAltitudeM).toBe(3_200);
    expect(banded?.rimSpinMps).toBeCloseTo(Math.sqrt(9.80665 * 3_200), 3);
    expect(banded?.rotationS).toBeCloseTo((2 * Math.PI * 3_200) / (banded?.rimSpinMps ?? 1), 3);

    if (!banded) throw new Error('expected cylinder physics readout');
    const fmt = formatCylinderPhysicsReadout(banded);
    expect(fmt.gravity).toBe('1.00 g');
    expect(fmt.diameter).toBe('6.4 km');
    expect(fmt.zeroGAltitude).toBe('3.20 km');

    const deep = computeCylinderPhysicsReadout({
      preset: 'deep-cylinder',
      ends: 'caps',
      bands: 1,
      generator: 'oneill-habitat-v1',
    });
    expect(deep?.gravityG).toBeCloseTo(0.7, 5);
    expect(deep?.diameterM).toBe(16_000);
    expect(deep?.zeroGAltitudeM).toBe(8_000);

    // Matching live RingSpec physics overrides preset approximations.
    const live = computeCylinderPhysicsReadout(
      { preset: 'closed-cylinder', ends: 'caps', bands: 1, generator: 'oneill-habitat-v1' },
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

  it('includes focus-visible, prefers-reduced-motion without !important, Clean View, and complete #3075 forced-colors CSS rules', () => {
    expect(WORLD_LAB_CSS).toContain(':focus-visible');
    expect(WORLD_LAB_CSS).toContain('@media (prefers-reduced-motion: no-preference)');
    expect(WORLD_LAB_CSS).toContain('@starting-style');
    expect(WORLD_LAB_CSS).toContain('@supports (content-visibility: auto)');
    expect(WORLD_LAB_CSS).toContain('contain-intrinsic-size: auto 84px;');
    expect(WORLD_LAB_CSS).toContain('scale: none;');
    expect(WORLD_LAB_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(WORLD_LAB_CSS).not.toContain('!important');
    expect(WORLD_LAB_CSS).toContain('@media (forced-colors: active)');
    expect(WORLD_LAB_CSS).toContain('html.aw-clean .aw-panel.aw-p-world-lab');
    expect(WORLD_LAB_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-world-lab');
    expect(WORLD_LAB_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-world-lab');
    expect(WORLD_LAB_CSS).toContain('forced-color-adjust: auto');

    const fcStart = WORLD_LAB_CSS.indexOf('@media (forced-colors: active)');
    const fcBlock = WORLD_LAB_CSS.slice(fcStart);
    expect(fcBlock).toContain('.aw-ui button.aw-worldlab-open:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui button.aw-worldlab-showcase-copy:hover');
    expect(fcBlock).toContain('.aw-ui button.aw-worldlab-search-clear');
    expect(fcBlock).toContain('.aw-ui button.aw-worldlab-cat-filter');
    expect(fcBlock).toContain('.aw-ui button.aw-worldlab-secondary');
    expect(fcBlock).toContain('.aw-ui button.aw-worldlab-switch');
    expect(fcBlock).toContain('button.aw-worldlab-cat-filter[aria-pressed="true"]');
    expect(fcBlock).toContain('button.aw-worldlab-primary');
    expect(fcBlock).toContain('.aw-ui button.aw-worldlab-band:disabled');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('.aw-worldlab-search::placeholder');
    expect(fcBlock).toContain('.aw-worldlab-seed-input::placeholder');
    expect(fcBlock).toContain('.aw-worldlab-dialog button:focus-visible');
    expect(fcBlock).toContain('.aw-worldlab-search:focus-visible');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('blocks arrays & prototype-inherited fields, caps generators, strips control chars, guards physics readout & ships all 5 Clean View selectors', () => {
    expect(normalizeWorldLabDetail([]).active).toBe(false);

    const proto = Object.create({
      active: true,
      open: true,
      currentHref: '/r/proto',
      selection: { preset: 'deep-cylinder', ends: 'caps', bands: 6, generator: 'oneill-banded-v1' },
      generators: [{ id: 'proto-gen', label: 'Proto' }],
      specPhysics: { ends: 'caps', radiusM: 3200, widthM: 32000, gravityG: 1 },
    });
    const cleanProto = normalizeWorldLabDetail(proto);
    expect(cleanProto.active).toBe(false);
    expect(cleanProto.open).toBeUndefined();
    expect(cleanProto.currentHref).toBe('/r/amber-hollow');
    expect(cleanProto.generators).toBeUndefined();
    expect(cleanProto.specPhysics).toBeUndefined();

    const overGens = Array.from({ length: MAX_WORLD_LAB_GENERATORS + 12 }, (_, i) => ({
      id: `gen-${i}`,
      label: `Gen\u0007\u001b ${i}`,
      description: 'Desc\u0000\u007f',
    }));
    const capped = normalizeWorldLabDetail({
      active: true,
      currentHref: '/r/amber\u0000?flags=world-lab',
      generators: [null, [], ...overGens],
    });
    expect(capped.currentHref).toBe('/r/amber?flags=world-lab');
    expect(capped.generators).toHaveLength(MAX_WORLD_LAB_GENERATORS);
    expect(capped.generators?.[0]?.label).toBe('Gen 0');
    expect(capped.generators?.[0]?.description).toBe('Desc');

    const badFmt = formatCylinderPhysicsReadout({
      gravityG: Number.NaN,
      radiusM: Number.POSITIVE_INFINITY,
      diameterM: 1e308,
      rimSpinMps: -5,
      rotationS: Number.NaN,
      zeroGAltitudeM: Number.POSITIVE_INFINITY,
    });
    expect(badFmt.gravity).toBe('0.00 g');
    expect(badFmt.diameter).toBe('1000000.0 km');
    expect(badFmt.rimSpin).toBe('0.0 m/s');
    expect(badFmt.period).toBe('0.0 s (0.00 min)');
    expect(badFmt.zeroGAltitude).toBe('0.00 km');

    expect(WORLD_LAB_CSS).toContain('.aw-clean .aw-panel.aw-p-world-lab');
    expect(WORLD_LAB_CSS).toContain('body.aw-clean .aw-panel.aw-p-world-lab');
    expect(WORLD_LAB_CSS).toContain('body.aw-clean dialog.aw-worldlab-dialog');
    expect(WORLD_LAB_CSS).toContain('width: min(38rem, calc(100dvw - 2rem));');
    expect(WORLD_LAB_CSS).toContain('max-height: calc(100dvh - 36px);');
    expect(WORLD_LAB_CSS).not.toContain('calc(100dvh - 140px)');
    expect(WORLD_LAB_CSS).not.toContain('calc(100dvh - 328px)');
  });
});

// Node unit tests for Wave 40 Field Guide Signature World Experience & Ring Specimen parsers (#5678).
import { describe, expect, it } from 'vitest';
import {
  FIELD_GUIDE_EXPERIENCES_STORAGE_KEY,
  FIELD_GUIDE_SPECIMENS_STORAGE_KEY,
  hydratePersistedExperienceHighlight,
  hydratePersistedSpecimenHighlight,
  parseRingSpecimenDiscovery,
  parseWorldExperienceDiscovery,
  WORLD_EXPERIENCE_GUIDE_META,
} from './experience-entries.ts';
import {
  applyFieldGuideDiscoveryUpdate,
  FIELD_GUIDE_EXPERIENCE_EVENT,
  FIELD_GUIDE_FAUNA_EVENT,
  FIELD_GUIDE_LIVE_DISCOVERY_EVENTS,
  FIELD_GUIDE_SPECIMEN_EVENT,
  parseFieldGuideLiveDiscovery,
} from './live-discoveries.ts';

describe('Field Guide Wave 40 experience & specimen entries (#5678)', () => {
  it('registers both Wave 40 live discovery events in FIELD_GUIDE_LIVE_DISCOVERY_EVENTS', () => {
    expect(FIELD_GUIDE_LIVE_DISCOVERY_EVENTS).toContain(FIELD_GUIDE_EXPERIENCE_EVENT);
    expect(FIELD_GUIDE_LIVE_DISCOVERY_EVENTS).toContain(FIELD_GUIDE_SPECIMEN_EVENT);
    expect(Object.keys(WORLD_EXPERIENCE_GUIDE_META)).toHaveLength(5);
  });

  it('formats all 5 Signature World Experience archetypes with physical context and shareable /r/ paths', () => {
    const monolith = parseFieldGuideLiveDiscovery(FIELD_GUIDE_EXPERIENCE_EVENT, {
      kind: 'monolith-sanctuary',
      provinceStyleId: 'stillwater-pans',
      builderStyleFamily: 'radial',
      inscriptionConcepts: ['signal', 'origin', 'vault'],
      sharePath: '/r/aurelia?s=3000&u=120',
    });
    expect(monolith?.action).toBe('set');
    if (monolith?.action === 'set') {
      expect(monolith.highlight.kind).toBe('experience');
      expect(monolith.highlight.tier).toBe('M4');
      expect(monolith.highlight.title).toContain('Resonant Monolith Sanctuary');
      expect(monolith.highlight.summary).toContain('signal · origin · vault');
      expect(monolith.highlight.summary).toContain('/r/aurelia?s=3000&u=120');
    }

    const spire = parseWorldExperienceDiscovery({
      kind: 'geothermal-updraft-spire',
      provinceStyleId: 'needle-sea',
      updraftMps: 11.4,
      sharePath: '/r/aurelia?s=7500&u=-400',
    });
    expect(spire?.action).toBe('set');
    if (spire?.action === 'set') {
      expect(spire.highlight.summary).toContain('+11.4 m/s lift');
    }

    const corridor = parseWorldExperienceDiscovery({
      kind: 'migration-corridor',
      provinceStyleId: 'bloom-downs',
      corridorLengthKm: 5.6,
    });
    expect(corridor?.action).toBe('set');
    if (corridor?.action === 'set') {
      expect(corridor.highlight.summary).toContain('5.6 km route');
    }

    const bloom = parseWorldExperienceDiscovery({
      kind: 'biolum-bloom-valley',
      provinceStyleId: 'redwold',
      peakWindow: 'dusk-night',
    });
    expect(bloom?.action).toBe('set');
    if (bloom?.action === 'set') {
      expect(bloom.highlight.summary).toContain('Dusk Night');
    }

    const mirror = parseWorldExperienceDiscovery({
      kind: 'tidal-mirror-basin',
      provinceStyleId: 'stillwater-pans',
    });
    expect(mirror?.action).toBe('set');
  });

  it('parses fauna morphology, alien flora lineage, and province anomaly specimens cleanly', () => {
    const fauna = parseFieldGuideLiveDiscovery(FIELD_GUIDE_SPECIMEN_EVENT, {
      category: 'fauna-morphology',
      name: 'Sail-Crested Strider',
      archetype: 'grazer',
      traitsSummary: 'Elongated low-gravity limbs with twin acoustic crests',
      gravityG: 0.35,
      starClass: 'red',
      sharePath: '/r/vesper?s=1200&u=40',
    });
    expect(fauna?.action).toBe('set');
    if (fauna?.action === 'set') {
      expect(fauna.highlight.kind).toBe('specimen');
      expect(fauna.highlight.title).toBe('Ring Fauna · Sail-Crested Strider');
      expect(fauna.highlight.summary).toContain('0.35 g');
      expect(fauna.highlight.summary).toContain('Red star');
      expect(fauna.highlight.summary).toContain('/r/vesper?s=1200&u=40');
    }

    const flora = parseRingSpecimenDiscovery({
      category: 'flora-lineage',
      name: 'Helix Spire-Bough',
      archetype: 'spiral-spire',
      traitsSummary: 'Golden-angle whorled trunk with dusk lantern fruiting pods',
      starClass: 'orange',
    });
    expect(flora?.action).toBe('set');
    if (flora?.action === 'set') {
      expect(flora.highlight.title).toBe('Alien Flora · Helix Spire-Bough');
    }

    const anomaly = parseRingSpecimenDiscovery({
      category: 'province-anomaly',
      name: 'Basalt Chitin Terrace',
      archetype: 'banded-reach',
      traitsSummary: 'High-strangeness columnar basalt interleaved with waxy strata',
    });
    expect(anomaly?.action).toBe('set');
    if (anomaly?.action === 'set') {
      expect(anomaly.highlight.title).toBe('Province Anomaly · Basalt Chitin Terrace');
    }
  });

  it('strips control chars, rejects unsafe share URLs, and rejects prototype-inherited payloads', () => {
    const protoDetail = Object.create({
      kind: 'monolith-sanctuary',
      category: 'fauna-morphology',
      name: 'Spoofed',
      archetype: 'grazer',
      sharePath: '/r/spoof?s=0&u=0',
    });
    expect(parseWorldExperienceDiscovery(protoDetail)).toBeNull();
    expect(parseRingSpecimenDiscovery(protoDetail)).toBeNull();

    const unsafe = parseWorldExperienceDiscovery({
      kind: 'monolith-sanctuary',
      label: 'Sanctuary\u0000\u001b[31m\nAlpha',
      sharePath: 'javascript:alert(1)',
    });
    expect(unsafe?.action).toBe('set');
    if (unsafe?.action === 'set') {
      expect(unsafe.highlight.title).not.toContain('\u0000');
      expect(unsafe.highlight.title).not.toContain('\u001b');
      expect(unsafe.highlight.summary).not.toContain('javascript:');
    }

    // Deterministic ordering in applyFieldGuideDiscoveryUpdate.
    const uFauna = parseFieldGuideLiveDiscovery(FIELD_GUIDE_FAUNA_EVENT, { speciesId: 'glider' });
    const uExp = parseFieldGuideLiveDiscovery(FIELD_GUIDE_EXPERIENCE_EVENT, {
      kind: 'tidal-mirror-basin',
      provinceStyleId: 'stillwater-pans',
    });
    const uSpec = parseFieldGuideLiveDiscovery(FIELD_GUIDE_SPECIMEN_EVENT, {
      category: 'flora-lineage',
      name: 'Ribbed Dome',
      archetype: 'ribbed-dome',
    });
    expect(uSpec).not.toBeNull();
    expect(uExp).not.toBeNull();
    expect(uFauna).not.toBeNull();
    if (!uSpec || !uExp || !uFauna) return;
    let list = applyFieldGuideDiscoveryUpdate([], uSpec);
    list = applyFieldGuideDiscoveryUpdate(list, uExp);
    list = applyFieldGuideDiscoveryUpdate(list, uFauna);
    expect(list.map((h) => h.kind)).toEqual(['fauna', 'experience', 'specimen']);
  });

  it('hydrates persisted experiences and specimens scoped to the active ring with 16 KB guard (#6475)', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
    };
    map.set(
      FIELD_GUIDE_EXPERIENCES_STORAGE_KEY,
      JSON.stringify([
        {
          ringKey: 'rk-other',
          siteId: 's-other',
          kind: 'tidal-mirror-basin',
          provinceStyleId: 'stillwater-pans',
          discoveredAtMs: 5_000,
          sharePath: '/r/other?s=100&u=0',
        },
        {
          ringKey: 'rk-1',
          siteId: 's-1',
          kind: 'monolith-sanctuary',
          provinceStyleId: 'redwold',
          discoveredAtMs: 1_000,
          sharePath: '/r/alpha?s=2000&u=50',
        },
        {
          ringKey: 'rk-1',
          siteId: 's-2',
          kind: 'geothermal-updraft-spire',
          provinceStyleId: 'needle-sea',
          discoveredAtMs: 2_000,
          sharePath: '/r/alpha?s=5000&u=-10',
        },
      ]),
    );
    map.set(
      FIELD_GUIDE_SPECIMENS_STORAGE_KEY,
      JSON.stringify([
        {
          ringKey: 'rk-1',
          category: 'flora-lineage',
          specimenId: 'flora:spiral-spire:orchid-spire-petal',
          name: 'Spiral Spire',
          archetype: 'spiral-spire',
          traitsSummary: '4-tier Orchid Spire Petal canopy',
          gravityG: 0.9,
          starClass: 'orange',
          sharePath: '/r/alpha?s=2000&u=50',
          discoveredAtMs: 1_500,
        },
      ]),
    );

    const exp = hydratePersistedExperienceHighlight(storage, 'rk-1');
    expect(exp?.action).toBe('set');
    if (exp?.action === 'set') {
      expect(exp.highlight.title).toContain('Geothermal Updraft Spire');
      expect(exp.highlight.summary).toContain('/r/alpha?s=5000&u=-10');
      expect(exp.highlight.summary).toContain('(+1 more on this ring)');
    }

    const spec = hydratePersistedSpecimenHighlight(storage, 'rk-1');
    expect(spec?.action).toBe('set');
    if (spec?.action === 'set') {
      expect(spec.highlight.title).toBe('Alien Flora · Spiral Spire');
      expect(spec.highlight.summary).toContain('0.90 g');
    }

    // Empty when active ring has no discoveries or payload exceeds 16 KB cap.
    expect(hydratePersistedExperienceHighlight(storage, 'rk-missing')).toBeNull();
    map.set(FIELD_GUIDE_EXPERIENCES_STORAGE_KEY, 'x'.repeat(20_000));
    expect(hydratePersistedExperienceHighlight(storage, 'rk-1')).toBeNull();
  });
});

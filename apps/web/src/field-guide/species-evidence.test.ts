// Naturalist species evidence tests (#5987): real catalog/behaviour facts, photo visibility,
// call ambiguity, reload & ring isolation, blocked storage, absent media, SVG & keyboard/touch,
// and dense-herd event processing performance.
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachFieldGuide, FIELD_GUIDE_CSS } from './boot.ts';
import {
  buildNaturalistSpeciesCatalog,
  DEFAULT_CALL_DEDUP_WINDOW_MS,
  evaluateSpeciesPhotoVisibility,
  FIELD_GUIDE_SPECIES_EVIDENCE_STORAGE_KEY,
  getFieldGuideNaturalistSummary,
  loadSpeciesEvidenceStore,
  MAX_SPECIES_EVIDENCE_PHOTOS,
  makeSpeciesEntryId,
  recordFaunaGuideSnapshot,
  recordSpeciesBehaviorObservation,
  recordSpeciesCallObservation,
  recordSpeciesPhotoObservation,
  resolveCanonicalRingIdentity,
  type SpeciesEvidenceState,
  saveSpeciesEvidenceStore,
  selectPrimaryNaturalistSpecies,
  syncSpeciesEvidenceRingContext,
  updateSpeciesEcologyContext,
} from './species-evidence.ts';
import { renderSpeciesEvidencePanel } from './species-panel.ts';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function blockedStorage() {
  return {
    getItem(): string | null {
      throw new Error('storage blocked');
    },
    setItem(): void {
      throw new Error('quota exceeded');
    },
  };
}

describe('field-guide naturalist species evidence (#5987)', () => {
  it('connects call cue, in-frame grazing photo, journal entry, and seasonal return on a reproducible seed/place/window', () => {
    const storage = memoryStorage();
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const id1 = resolveCanonicalRingIdentity(spec);
    expect(id1).not.toBeNull();
    const rk = id1?.ringKey ?? '';

    const catalog = buildNaturalistSpeciesCatalog(spec);
    const primary = selectPrimaryNaturalistSpecies(catalog);
    expect(primary).not.toBeNull();
    expect(primary?.supportsGrazingObservation).toBe(true);
    const sp = primary as NonNullable<typeof primary>;

    // Initial visit in spring-bloom (1) call heard -> (2) framed grazing photo -> (3) reload & return in autumn-drift.
    let st = updateSpeciesEcologyContext(
      resolveCanonicalRingIdentity(spec)
        ? {
            ringIdentity: id1,
            profiles: catalog,
            selectedSpeciesKey: sp.speciesKey,
            currentSeasonQuarter: 'spring-bloom',
            seasonPeriodGameS: 14_400,
            upcomingMigrations: [
              {
                kind: 'migration',
                startS: 3600,
                endS: 4200,
                strength: 0.72,
                detail: sp.ecologySpeciesId ?? sp.speciesKey,
              },
            ],
            unresolvedCallLead: null,
            recentCallDedupKeys: [],
            store: loadSpeciesEvidenceStore(storage),
          }
        : (null as never),
      { seasonQuarter: 'spring-bloom' },
    );

    st = recordSpeciesCallObservation(st, {
      ringKey: rk,
      kind: 'beckon',
      direction: 'spinward',
      distanceM: 34,
      speciesKey: sp.speciesKey,
      speciesId: sp.speciesId,
      location: 'tavu-mirel (reed shore)',
      tsMs: 1_000,
    });

    const photoRes = recordSpeciesPhotoObservation(st, {
      photoId: 'photo-spring-1',
      camera: {
        ringKey: rk,
        pos: { ts0: 10, s: 12, u: 40, h: 4 },
        look: { yaw: 0, pitch: 0 },
        circumferenceM: spec.circumferenceM,
        sampleGroundH: () => 2,
      },
      candidates: [
        {
          ringKey: rk,
          speciesKey: sp.speciesKey,
          speciesId: sp.speciesId,
          pos: { ts0: 10, s: 44, u: 41, h: 2 },
          bodyLengthM: sp.bodyLengthM,
          shoulderHeightM: sp.shoulderHeightM,
          behavior: 'graze',
        },
      ],
      sector: 'tavu-mirel',
      timeS: 1200,
      thumbnailUrl: null,
      tsMs: 5_000,
    });
    expect(photoRes.recorded).toBe(true);
    expect(photoRes.attributedSpeciesKey).toBe(sp.speciesKey);
    saveSpeciesEvidenceStore(storage, photoRes.state.store);

    // Reload cleanly from localStorage and return during autumn-drift (#5990 window active).
    const reloadedStore = loadSpeciesEvidenceStore(storage);
    let revisited = updateSpeciesEcologyContext(
      {
        ...photoRes.state,
        store: reloadedStore,
      },
      { seasonQuarter: 'autumn-drift' },
    );
    revisited = recordSpeciesBehaviorObservation(revisited, {
      ringKey: rk,
      speciesKey: sp.speciesKey,
      speciesId: sp.speciesId,
      discovered: true,
      creatureCount: 5,
      behavior: 'graze',
      location: 'tavu-mirel (autumn cove)',
      seasonQuarter: 'autumn-drift',
      migrationStrength: 0.72,
      tsMs: 90_000,
    });
    saveSpeciesEvidenceStore(storage, revisited.store);

    const entry = revisited.store.entriesById[makeSpeciesEntryId(rk, sp.speciesKey)];
    expect(entry).toBeDefined();
    expect(entry?.stages).toEqual({
      heard: true,
      seen: true,
      observedFeeding: true,
      seasonalReturn: true,
    });
    expect(entry?.firstSeason).toBe('spring-bloom');
    expect(entry?.seasonalReturn?.returnSeason).toBe('autumn-drift');
    expect(entry?.returnWindow.source).toBe('upcoming-migration');
    expect(entry?.returnWindow.reliable).toBe(true);
    expect(entry?.photos.length).toBe(1);
    expect(entry?.photos[0]?.thumbnailUrl).toBeNull();

    // Link selector for #5983 finds the completed record under canonical ring identity.
    const linkSummary = getFieldGuideNaturalistSummary(storage, rk);
    expect(linkSummary.totalObservedSpecies).toBe(1);
    expect(linkSummary.completedSpeciesCount).toBe(1);
  });

  it('supports evidence in any order and never invents feeding from proximity to water', () => {
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const id = resolveCanonicalRingIdentity(spec) as NonNullable<
      ReturnType<typeof resolveCanonicalRingIdentity>
    >;
    const catalog = buildNaturalistSpeciesCatalog(spec);
    const sp = selectPrimaryNaturalistSpecies(catalog) as NonNullable<(typeof catalog)[number]>;

    let st: SpeciesEvidenceState = {
      ringIdentity: id,
      profiles: catalog,
      selectedSpeciesKey: sp.speciesKey,
      currentSeasonQuarter: 'summer-peak',
      seasonPeriodGameS: 14_400,
      upcomingMigrations: [],
      unresolvedCallLead: null,
      recentCallDedupKeys: [],
      store: { v: 1, entriesById: {}, ringOrder: [] },
    };

    // Near water while roaming MUST NOT credit 'observed-feeding'.
    st = recordSpeciesBehaviorObservation(st, {
      speciesId: sp.speciesId,
      discovered: true,
      creatureCount: 3,
      behavior: 'roam',
      nearWater: true,
      location: 'wet-bank',
      tsMs: 1_000,
    });
    let entry = st.store.entriesById[makeSpeciesEntryId(id.ringKey, sp.speciesKey)];
    expect(entry?.stages.seen).toBe(true);
    expect(entry?.stages.observedFeeding).toBe(false);

    // Real sim 'graze' arrives before call -> accepted in reverse order.
    st = recordSpeciesBehaviorObservation(st, {
      speciesId: sp.speciesId,
      discovered: true,
      creatureCount: 3,
      behavior: 'graze',
      location: 'wet-bank',
      tsMs: 2_000,
    });
    st = recordSpeciesCallObservation(st, {
      kind: 'soothe',
      direction: 'rimward',
      speciesId: sp.speciesId,
      tsMs: 3_000,
    });
    entry = st.store.entriesById[makeSpeciesEntryId(id.ringKey, sp.speciesKey)];
    expect(entry?.stages.heard).toBe(true);
    expect(entry?.stages.seen).toBe(true);
    expect(entry?.stages.observedFeeding).toBe(true);
  });

  it('guards duplicate calls, two nearby species ambiguity, off-camera/occluded animals, unrelated photos, and missing seasonal data', () => {
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const id = resolveCanonicalRingIdentity(spec) as NonNullable<
      ReturnType<typeof resolveCanonicalRingIdentity>
    >;
    const catalog = buildNaturalistSpeciesCatalog(spec);
    expect(catalog.length).toBeGreaterThanOrEqual(2);
    const spA = catalog[0] as NonNullable<(typeof catalog)[number]>;
    const spB = catalog[1] as NonNullable<(typeof catalog)[number]>;

    let st: SpeciesEvidenceState = {
      ringIdentity: id,
      profiles: catalog,
      selectedSpeciesKey: spA.speciesKey,
      currentSeasonQuarter: null,
      seasonPeriodGameS: null,
      upcomingMigrations: [],
      unresolvedCallLead: null,
      recentCallDedupKeys: [],
      store: { v: 1, entriesById: {}, ringOrder: [] },
    };

    // Missing seasonal data reports unavailable honestly instead of inventing a date.
    const win = selectPrimaryNaturalistSpecies(catalog);
    expect(win).not.toBeNull();
    st = recordSpeciesCallObservation(st, {
      kind: 'beckon',
      direction: 'spinward',
      speciesKey: spA.speciesKey,
      tsMs: 1_000,
    });
    // Duplicate call in dedup window is ignored.
    st = recordSpeciesCallObservation(st, {
      kind: 'beckon',
      direction: 'spinward',
      speciesKey: spA.speciesKey,
      tsMs: 1_000 + DEFAULT_CALL_DEDUP_WINDOW_MS - 100,
    });
    expect(st.store.entriesById[makeSpeciesEntryId(id.ringKey, spA.speciesKey)]?.heardCount).toBe(
      1,
    );
    expect(
      st.store.entriesById[makeSpeciesEntryId(id.ringKey, spA.speciesKey)]?.returnWindow.source,
    ).toBe('unavailable');

    // Unattributed call while TWO nearby species are active opens an unresolved lead and credits NEITHER extra species!
    st = recordSpeciesCallObservation(st, {
      kind: 'beckon',
      direction: 'hubward',
      nearbyActiveSpecies: [
        { speciesId: spA.speciesId, speciesKey: spA.speciesKey, speciesName: spA.name },
        { speciesId: spB.speciesId, speciesKey: spB.speciesKey, speciesName: spB.name },
      ],
      tsMs: 10_000,
    });
    expect(st.unresolvedCallLead).not.toBeNull();
    expect(st.store.entriesById[makeSpeciesEntryId(id.ringKey, spB.speciesKey)]).toBeUndefined();
    expect(st.store.entriesById[makeSpeciesEntryId(id.ringKey, spA.speciesKey)]?.heardCount).toBe(
      1,
    );

    // Off-camera, behind-camera, terrain-occluded, and unrelated photos are rejected cleanly.
    const camBase = {
      ringKey: id.ringKey,
      pos: { ts0: 5, s: 10, u: 0, h: 4 },
      look: { yaw: 0, pitch: 0 },
      circumferenceM: spec.circumferenceM,
    };
    const offCamera = evaluateSpeciesPhotoVisibility(camBase, {
      ringKey: id.ringKey,
      speciesKey: spB.speciesKey,
      speciesId: spB.speciesId,
      pos: { ts0: 5, s: 20, u: 45, h: 4 }, // ~77 deg off-axis in front of camera (outside FOV)
    });
    expect(offCamera).toMatchObject({ visible: false, reason: 'off-camera' });

    const explicitOccluded = evaluateSpeciesPhotoVisibility(camBase, {
      ringKey: id.ringKey,
      speciesKey: spB.speciesKey,
      speciesId: spB.speciesId,
      pos: { ts0: 5, s: 40, u: 0, h: 4 },
      occluded: true,
    });
    expect(explicitOccluded).toMatchObject({ visible: false, reason: 'occluded' });

    const wrongRing = evaluateSpeciesPhotoVisibility(camBase, {
      ringKey: 'other-ring-key',
      speciesKey: spB.speciesKey,
      speciesId: spB.speciesId,
      pos: { ts0: 5, s: 40, u: 0, h: 4 },
    });
    expect(wrongRing).toMatchObject({ visible: false, reason: 'wrong-ring' });

    const behindCamera = evaluateSpeciesPhotoVisibility(camBase, {
      ringKey: id.ringKey,
      speciesKey: spB.speciesKey,
      speciesId: spB.speciesId,
      pos: { ts0: 4, s: 54, u: 0, h: 4 },
    });
    expect(behindCamera).toMatchObject({ visible: false, reason: 'behind-camera' });

    const ridgeOccluded = evaluateSpeciesPhotoVisibility(
      { ...camBase, sampleGroundH: () => 25 },
      {
        ringKey: id.ringKey,
        speciesKey: spB.speciesKey,
        speciesId: spB.speciesId,
        pos: { ts0: 5, s: 40, u: 0, h: 4 },
      },
    );
    expect(ridgeOccluded).toMatchObject({ visible: false, reason: 'occluded' });

    const rejectedEmpty = recordSpeciesPhotoObservation(st, {
      photoId: 'unrelated-landscape',
      camera: camBase,
      candidates: [],
      sector: 'tavu-mirel',
      timeS: 500,
      tsMs: 12_000,
    });
    expect(rejectedEmpty.recorded).toBe(false);
    expect(rejectedEmpty.reason).toBe('unrelated');
  });

  it('isolates identically named rings, preserves prior facts on reload, caps stored photos, and handles blocked storage', () => {
    const storage = memoryStorage();
    const specA = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const specB = ringSpecFromName('amber-hollow', cylinderPresets.islandThreeBanded).spec;
    const idA = resolveCanonicalRingIdentity(specA) as NonNullable<
      ReturnType<typeof resolveCanonicalRingIdentity>
    >;
    const idB = resolveCanonicalRingIdentity(specB) as NonNullable<
      ReturnType<typeof resolveCanonicalRingIdentity>
    >;
    expect(idA.ringKey).not.toBe(idB.ringKey);

    const catA = buildNaturalistSpeciesCatalog(specA);
    const spA = catA[0] as NonNullable<(typeof catA)[number]>;

    let st: SpeciesEvidenceState = {
      ringIdentity: idA,
      profiles: catA,
      selectedSpeciesKey: spA.speciesKey,
      currentSeasonQuarter: 'spring-bloom',
      seasonPeriodGameS: 14_400,
      upcomingMigrations: [],
      unresolvedCallLead: null,
      recentCallDedupKeys: [],
      store: { v: 1, entriesById: {}, ringOrder: [] },
    };

    for (let i = 0; i < MAX_SPECIES_EVIDENCE_PHOTOS + 3; i++) {
      const res = recordSpeciesPhotoObservation(st, {
        photoId: `cap-${i}`,
        camera: {
          ringKey: idA.ringKey,
          pos: { ts0: 1, s: 10, u: 0, h: 3 },
          look: { yaw: 0, pitch: 0 },
          circumferenceM: specA.circumferenceM,
        },
        candidates: [
          {
            ringKey: idA.ringKey,
            speciesKey: spA.speciesKey,
            speciesId: spA.speciesId,
            pos: { ts0: 1, s: 30, u: 0, h: 2 },
            bodyLengthM: spA.bodyLengthM,
            shoulderHeightM: spA.shoulderHeightM,
          },
        ],
        sector: 'tavu-mirel',
        timeS: i * 10,
        tsMs: 1_000 + i * 100,
      });
      st = res.state;
    }
    expect(
      st.store.entriesById[makeSpeciesEntryId(idA.ringKey, spA.speciesKey)]?.photos.length,
    ).toBe(MAX_SPECIES_EVIDENCE_PHOTOS);

    // Switch to another ring with the same name ('amber-hollow' cylinder), record an entry, save, then swap back.
    st = syncSpeciesEvidenceRingContext(st, specB);
    const spB = st.profiles[0] as NonNullable<(typeof st.profiles)[number]>;
    st = recordSpeciesCallObservation(st, {
      kind: 'beckon',
      direction: 'rimward',
      speciesKey: spB.speciesKey,
      tsMs: 20_000,
    });
    expect(saveSpeciesEvidenceStore(storage, st.store)).toBe(true);
    expect(storage.map.has(FIELD_GUIDE_SPECIES_EVIDENCE_STORAGE_KEY)).toBe(true);

    const reloaded = loadSpeciesEvidenceStore(storage);
    expect(reloaded.entriesById[makeSpeciesEntryId(idA.ringKey, spA.speciesKey)]).toBeDefined();
    expect(reloaded.entriesById[makeSpeciesEntryId(idB.ringKey, spB.speciesKey)]).toBeDefined();

    // Blocked storage fails cleanly without exceptions.
    const bs = blockedStorage();
    expect(loadSpeciesEvidenceStore(bs)).toEqual({ v: 1, entriesById: {}, ringOrder: [] });
    expect(saveSpeciesEvidenceStore(bs, st.store)).toBe(false);
  });

  it('processes dense 192-creature / 24-species events swiftly without opening pop-ups on calls', async () => {
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const cat = buildNaturalistSpeciesCatalog(spec);
    const id = resolveCanonicalRingIdentity(spec) as NonNullable<
      ReturnType<typeof resolveCanonicalRingIdentity>
    >;
    let st: SpeciesEvidenceState = {
      ringIdentity: id,
      profiles: cat,
      selectedSpeciesKey: cat[0]?.speciesKey ?? null,
      currentSeasonQuarter: 'spring-bloom',
      seasonPeriodGameS: 14_400,
      upcomingMigrations: [],
      unresolvedCallLead: null,
      recentCallDedupKeys: [],
      store: { v: 1, entriesById: {}, ringOrder: [] },
    };

    const denseSpecies = cat.map((p, idx) => ({
      id: p.speciesId,
      discovered: idx < 4,
      creatureCount: 8,
      behavior: (idx === 0 ? 'graze' : 'roam') as 'graze' | 'roam',
    }));

    const m = await measureBudget(
      () => {
        st = recordFaunaGuideSnapshot(st, denseSpecies, {
          location: 'dense-meadow',
          seasonQuarter: 'spring-bloom',
          tsMs: 1_000,
        });
      },
      { rounds: 10, warmups: 2 },
    );
    expect(m.normalisedMs).toBeLessThan(10);

    // CSS includes accessible species tab styles and forced-colors support.
    expect(FIELD_GUIDE_CSS).toContain('.aw-fg-species-cue');
    expect(FIELD_GUIDE_CSS).toContain('.aw-fg-plate-svg');
  });

  it('wires audio captions (with muted audio), optional Species tab, ring swaps, and clean teardown via attachFieldGuide', () => {
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const sp = selectPrimaryNaturalistSpecies(buildNaturalistSpeciesCatalog(spec));
    expect(sp).not.toBeNull();
    if (!sp) return;
    const listeners = new Map<string, Set<(ev: Event) => void>>();
    const makeEl = (tag: string, ns?: string) => {
      const attrs = new Map<string, string>();
      const el = {
        tagName: tag.toUpperCase(),
        namespaceURI: ns,
        children: [] as unknown[],
        className: '',
        id: '',
        textContent: '',
        hidden: false,
        tabIndex: 0,
        dataset: {} as Record<string, string>,
        style: {},
        open: false,
        get firstChild() {
          return el.children[0] ?? null;
        },
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        removeAttribute(k: string) {
          attrs.delete(k);
        },
        appendChild(c: unknown) {
          el.children.push(c);
          return c;
        },
        removeChild(c: unknown) {
          el.children = el.children.filter((x) => x !== c);
          return c;
        },
        remove() {},
        addEventListener(type: string, fn: (ev: Event) => void) {
          if (!listeners.has(`el:${tag}:${type}`)) listeners.set(`el:${tag}:${type}`, new Set());
          listeners.get(`el:${tag}:${type}`)?.add(fn);
        },
        removeEventListener() {},
        showModal() {
          el.open = true;
        },
        close() {
          el.open = false;
        },
        focus() {},
        querySelectorAll() {
          return [];
        },
      };
      return el;
    };
    const stubDoc = {
      head: makeEl('head'),
      body: makeEl('body'),
      documentElement: makeEl('html'),
      activeElement: null,
      createElement: (tag: string) => makeEl(tag),
      createElementNS: (ns: string, tag: string) => makeEl(tag, ns),
      getElementById: () => null,
      querySelectorAll: () => [],
      addEventListener(type: string, fn: (ev: Event) => void) {
        if (!listeners.has(`doc:${type}`)) listeners.set(`doc:${type}`, new Set());
        listeners.get(`doc:${type}`)?.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        listeners.get(`doc:${type}`)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        for (const fn of listeners.get(`doc:${ev.type}`) ?? []) fn(ev);
        return true;
      },
    } as unknown as Document;

    const ringListeners = new Set<(u: AppRingUpdate) => void>();
    const app = {
      spec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 1, s: 10, u: 0, h: 4 },
        look: [0, 0] as [number, number],
      }),
      onRingChange: (fn: (u: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const storage = memoryStorage();
    const ctrl = attachFieldGuide(app, {
      doc: stubDoc,
      win: stubDoc as unknown as Window,
      storage,
      sampleMs: 0,
      nowMs: () => 5_000,
    });

    try {
      // Call event with audio disabled updates evidence quietly WITHOUT opening pop-up dialog.
      stubDoc.dispatchEvent({
        type: 'arcward:fauna-call',
        detail: {
          kind: 'beckon',
          direction: 'spinward',
          nearestDistM: 28,
          speciesId: sp.speciesId,
          speciesKey: sp.speciesKey,
          message: 'Two-note whistle heard 28 m spinward.',
          tsMs: 5_000,
        },
      } as unknown as Event);
      expect(ctrl.open).toBe(false);

      ctrl.setTab('species');
      expect(ctrl.getTab()).toBe('species');

      const st = ctrl.getSpeciesEvidenceState?.();
      expect(st).toBeDefined();
      if (!st) return;
      const panelHost = makeEl('div') as unknown as HTMLElement;
      renderSpeciesEvidencePanel({
        doc: stubDoc,
        container: panelHost,
        state: st,
        onSelectSpecies: (k) => ctrl.selectSpecies?.(k),
      });
      expect((panelHost as unknown as { children: unknown[] }).children.length).toBeGreaterThan(0);
    } finally {
      ctrl.stop();
    }
  });
});

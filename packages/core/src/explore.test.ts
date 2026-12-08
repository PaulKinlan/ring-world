import { describe, expect, expectTypeOf, it } from 'vitest';
import { BUDGETS } from './budgets.ts';
import {
  ATLAS_VERSION,
  type AtlasEntry,
  type AtlasSnapshot,
  FEATURE_KIND_IDS,
  type Feature,
  type FeatureKind,
  type FeatureRef,
  featureRefKey,
  parseFeatureRefKey,
  parseSectorKey,
  type SectorFeatures,
  sectorKey,
  type Waypoint,
} from './explore.ts';
import {
  type GenJob,
  type GenResult,
  type GenResultOf,
  isMessage,
  type MainToSim,
  PROTOCOL_VERSION,
  type SimToMain,
  type SurveyResult,
} from './messages.ts';

describe('feature kind ids', () => {
  it('assigns unique non-negative byte ids to every FeatureKind', () => {
    const ids = Object.values(FEATURE_KIND_IDS);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => Number.isInteger(id) && id >= 0 && id <= 255)).toBe(true);
  });

  it('keeps ids stable across versions', () => {
    expect(FEATURE_KIND_IDS).toEqual({
      peak: 0,
      ridge: 1,
      canyon: 2,
      basin: 3,
      vista: 4,
      shore: 5,
      waterfall: 6,
    });
    expectTypeOf<keyof typeof FEATURE_KIND_IDS>().toEqualTypeOf<FeatureKind>();
    expect(ATLAS_VERSION).toBe(1);
  });
});

describe('featureRefKey', () => {
  it('round-trips canonical refs including negative j and safe-integer bounds', () => {
    const samples: readonly FeatureRef[] = [
      { i: 0, j: 0, id: 0 },
      { i: 12, j: -3, id: 45 },
      { i: 999_999, j: -42_000, id: 0xffff_ffff },
      { i: -1, j: -1, id: -1 },
      { i: Number.MAX_SAFE_INTEGER, j: Number.MIN_SAFE_INTEGER, id: 7 },
    ];
    const keys = samples.map((ref) => featureRefKey(ref));
    expect(new Set(keys).size).toBe(samples.length);
    expect(keys[1]).toBe('12/-3/45');
    for (let k = 0; k < samples.length; k++) {
      expect(parseFeatureRefKey(keys[k] as string)).toEqual(samples[k]);
    }
    expect(featureRefKey({ i: -0, j: -0, id: -0 })).toBe('0/0/0');
  });

  it('rejects non-safe-integer refs when formatting', () => {
    expect(() => featureRefKey({ i: 1.5, j: 0, id: 0 })).toThrow(RangeError);
    expect(() => featureRefKey({ i: 0, j: Number.NaN, id: 0 })).toThrow(RangeError);
    expect(() => featureRefKey({ i: 0, j: 0, id: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(() => featureRefKey({ i: Number.MAX_SAFE_INTEGER + 1, j: 0, id: 0 })).toThrow(
      RangeError,
    );
  });

  it('returns null for malformed, non-canonical or unsafe-integer keys', () => {
    const bad = [
      '',
      '1/2',
      '1/2/3/4',
      '1/2/',
      '/1/2',
      ' 1/2/3',
      '1/2/3 ',
      '-0/0/0',
      '0/-0/0',
      '01/2/3',
      '+1/2/3',
      '1/2.5/3',
      'a/b/c',
      '9007199254740992/0/0',
      '0/-9007199254740992/0',
    ];
    for (const key of bad) {
      expect(parseFeatureRefKey(key), key).toBeNull();
    }
  });
});

describe('sectorKey', () => {
  it('round-trips canonical sector pairs including negative j and safe-integer bounds', () => {
    const samples: readonly { i: number; j: number }[] = [
      { i: 0, j: 0 },
      { i: 12, j: -3 },
      { i: 999_999, j: -42_000 },
      { i: -1, j: -1 },
      { i: Number.MAX_SAFE_INTEGER, j: Number.MIN_SAFE_INTEGER },
    ];
    const keys = samples.map(({ i, j }) => sectorKey(i, j));
    expect(new Set(keys).size).toBe(samples.length);
    expect(keys[1]).toBe('12/-3');
    for (let k = 0; k < samples.length; k++) {
      expect(parseSectorKey(keys[k] as string)).toEqual(samples[k]);
    }
    expect(sectorKey(-0, -0)).toBe('0/0');
  });

  it('rejects non-safe-integer indices when formatting', () => {
    expect(() => sectorKey(1.5, 0)).toThrow(RangeError);
    expect(() => sectorKey(0, Number.NaN)).toThrow(RangeError);
    expect(() => sectorKey(Number.POSITIVE_INFINITY, 0)).toThrow(RangeError);
    expect(() => sectorKey(Number.MAX_SAFE_INTEGER + 1, 0)).toThrow(RangeError);
  });

  it('returns null for malformed, non-canonical or unsafe-integer keys', () => {
    const bad = [
      '',
      '1',
      '1/2/3',
      '1/',
      '/2',
      ' 1/2',
      '1/2 ',
      '-0/0',
      '0/-0',
      '01/2',
      '+1/2',
      '1/2.5',
      'a/b',
      '9007199254740992/0',
      '0/-9007199254740992',
    ];
    for (const key of bad) {
      expect(parseSectorKey(key), key).toBeNull();
    }
  });
});

describe('explore messages, jobs and budgets', () => {
  const pos = { ts0: 10, s: 12.5, u: -400, h: 850 };
  const ref: FeatureRef = { i: 4, j: -2, id: 9 };
  const entry: AtlasEntry = {
    ref,
    kind: 'vista',
    nameSeed: 12345,
    pos,
    atMs: 1_700_000_000_000,
    how: 'arrived',
  };
  const waypoint: Waypoint = { id: 1, pos, label: 'Kesh Overlook', feature: ref };
  const bareWaypoint: Waypoint = { id: 2, pos, label: 'Camp' };
  const snapshot: AtlasSnapshot = {
    ringKey: '1-dev:orbital:42',
    entries: [entry, { ...entry, ref: { i: 4, j: -2, id: 10 }, kind: 'peak', how: 'surveyed' }],
    waypoints: [waypoint, bareWaypoint],
    sectorsVisited: 3,
  };

  it('recognises all new explore message types in isMessage', () => {
    const mainMsgs: readonly MainToSim[] = [
      { v: PROTOCOL_VERSION, type: 'loadAtlas', snapshot },
      { v: PROTOCOL_VERSION, type: 'loadAtlas', snapshot: null },
      { v: PROTOCOL_VERSION, type: 'setWaypoint', pos, label: 'Kesh Overlook', feature: ref },
      { v: PROTOCOL_VERSION, type: 'setWaypoint', pos, label: 'Camp' },
      { v: PROTOCOL_VERSION, type: 'clearWaypoint', id: 1 },
    ];
    const simMsgs: readonly SimToMain[] = [
      { v: PROTOCOL_VERSION, type: 'discovery', entry },
      { v: PROTOCOL_VERSION, type: 'atlas', snapshot },
    ];
    for (const msg of [...mainMsgs, ...simMsgs]) {
      expect(isMessage(msg), msg.type).toBe(true);
      expect(isMessage({ ...msg, v: 2 }), `${msg.type} v2`).toBe(false);
    }
    // Job payloads travel inside transport's job envelope, not as standalone messages.
    expect(isMessage({ v: PROTOCOL_VERSION, type: 'genSectorFeatures' })).toBe(false);
    expect(isMessage({ v: PROTOCOL_VERSION, type: 'sectorFeatures' })).toBe(false);
    expect(structuredClone(snapshot)).toEqual(snapshot);

    const withVisited: AtlasSnapshot = {
      ...snapshot,
      visitedSectors: [sectorKey(4, -2), sectorKey(5, -2), sectorKey(5, -1)],
    };
    expect(structuredClone(withVisited)).toEqual(withVisited);
    expect(isMessage({ v: PROTOCOL_VERSION, type: 'atlas', snapshot: withVisited })).toBe(true);
    expectTypeOf<AtlasSnapshot['visitedSectors']>().toEqualTypeOf<string[] | undefined>();
  });

  it('keeps SurveyResult.feature optional with the expected shape', () => {
    const bare: SurveyResult = { kind: 'ground', distanceM: 42 };
    expect(bare.feature).toBeUndefined();
    const snapped: SurveyResult = {
      kind: 'ground',
      distanceM: 42,
      feature: { ref, kind: 'canyon', nameSeed: 77, discovered: false },
    };
    expect(snapped.feature?.discovered).toBe(false);
    expectTypeOf<NonNullable<SurveyResult['feature']>>().toEqualTypeOf<{
      ref: FeatureRef;
      kind: FeatureKind;
      nameSeed: number;
      discovered: boolean;
    }>();
  });

  it('pairs genSectorFeatures with sectorFeatures in GenResultOf', () => {
    type Job = Extract<GenJob, { kind: 'genSectorFeatures' }>;
    type Res = Extract<GenResult, { kind: 'sectorFeatures' }>;
    expectTypeOf<Job>().toEqualTypeOf<{
      kind: 'genSectorFeatures';
      ringKey: string;
      i: number;
      j: number;
    }>();
    expectTypeOf<GenResultOf<Job>>().toEqualTypeOf<Res>();
    expectTypeOf<GenResultOf<Job>['data']>().toEqualTypeOf<SectorFeatures>();
    expectTypeOf<
      GenResultOf<Extract<GenJob, { kind: 'genTile' }>>['kind']
    >().toEqualTypeOf<'tile'>();
    expectTypeOf<
      GenResultOf<Extract<GenJob, { kind: 'genOverview' }>>['kind']
    >().toEqualTypeOf<'overview'>();
    expectTypeOf<
      GenResultOf<Extract<GenJob, { kind: 'genPlants' }>>['kind']
    >().toEqualTypeOf<'plants'>();
    expectTypeOf<
      GenResultOf<Extract<GenJob, { kind: 'genTreeMesh' }>>['kind']
    >().toEqualTypeOf<'treeMesh'>();
    expectTypeOf<
      GenResultOf<Extract<GenJob, { kind: 'genWaterNetwork' }>>['kind']
    >().toEqualTypeOf<'waterNetwork'>();

    const feature: Feature = { id: 9, kind: 'peak', pos, score: 0.92, sizeM: 35, nameSeed: 123 };
    const result: GenResultOf<Job> = {
      kind: 'sectorFeatures',
      data: { ringKey: '1-dev:orbital:42', i: 4, j: -2, features: [feature] },
    };
    expect(result.data.features).toHaveLength(1);
  });

  it('defines the explore budgets', () => {
    expect(BUDGETS).toMatchObject({ sectorFeaturesMs: 30, featureLookupUs: 20 });
  });
});

import { decodeSector } from '@arcward/address';
import { INPUT_BUTTONS, type RingPos, TILE_BASE_M } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { heightAt, raycastGround, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input } from '../core/test-fixtures.ts';
import { createWorld, setRing } from '../core/world.ts';
import { intersectRingArch, sectorCoordsAt, sectorNameAt, viewDirection } from './arch.ts';
import {
  findRepairableRelayNear,
  getArtificialRepairedMask,
  relaySubstationPosForSegment,
  repairArtificialSegment,
} from './artificial-state.ts';
import {
  isSurveyPosOnOptionBWindow,
  isSurveySNormOnOptionBWindow,
  resolveSurveyOptionBBandPairs,
  SURVEY_OPTION_B_WINDOW_MARGIN,
  snapSurveyPosToLandStripInto,
} from './option-b.ts';
import { groundSurveyRangeM, surveyView, surveyViewWithHit } from './survey.ts';
import { system as surveySystem } from './system.ts';

describe('survey pointer — arch geometry & worldgen raycast', () => {
  it('arch distance matches 01 formula 2 * r * sin(phi / 2) on every ring preset', () => {
    const anglesDeg = [30, 60, 90, 120, 180] as const;
    for (const [classId, overrides] of Object.entries(presets)) {
      const { spec } = ringSpecFromName(`survey-${classId}`, overrides);
      const pos: RingPos = { ts0: 10, s: 12.5, u: 0, h: 0 };

      for (const deg of anglesDeg) {
        const phi = (deg * Math.PI) / 180;
        // Design 01: point at angle phi round the ring appears at elevation phi / 2 above level.
        const elev = phi / 2;
        const dir = viewDirection(0, elev);
        const hit = intersectRingArch(spec, pos, dir);
        expect(hit, `${classId} at ${deg} deg`).not.toBeNull();
        const expectedDist = 2 * spec.radiusM * Math.sin(phi / 2);
        // Relative precision better than 1e-12 even on a 153-million-km great ring.
        expect(Math.abs((hit?.distanceM ?? 0) - expectedDist) / expectedDist).toBeLessThan(1e-12);
        expect(Math.abs((hit?.phiRad ?? 0) - phi)).toBeLessThan(1e-9);
        expect(hit?.uM).toBeCloseTo(0, 6);
      }
    }
  });

  it('reports open sky when aiming sideways past the rim walls', () => {
    const { spec } = ringSpecFromName('survey-small', presets.small);
    const ctx = ringContext(spec);
    const pos: RingPos = { ts0: 5, s: 0, u: 0, h: 2000 };
    // Aim straight across (+u, yaw = pi/2) at pitch = 30 deg -> exits rim wall into open sky.
    const res = surveyView(ctx, { pos, yaw: Math.PI / 2, pitch: Math.PI / 6 });
    expect(res).toEqual({ kind: 'sky' });
  });

  it('rejects ground hits outside the ring band (+/- widthM/2) when aiming outward near a rim', () => {
    const { spec } = ringSpecFromName('survey-rim', presets.small);
    const ctx = ringContext(spec);
    const halfW = spec.widthM * 0.5;
    // Stand high near the +W/2 rim and aim outward and slightly downward so the ray exits the
    // ring band above the terrain, even though extrapolated worldgen heights exist beyond +W/2.
    const rimGround = heightAt(ctx, 5, 0, halfW - 10);
    const high = Math.max(rimGround, ctx.maxPossibleHeightM) + 500;
    const outPlus = surveyView(ctx, {
      pos: { ts0: 5, s: 0, u: halfW - 10, h: high },
      yaw: Math.PI / 2,
      pitch: -0.25,
    });
    expect(outPlus).toEqual({ kind: 'sky' });

    // Same near the -W/2 rim aiming toward -u.
    const outMinus = surveyView(ctx, {
      pos: { ts0: 5, s: 0, u: -(halfW - 10), h: high },
      yaw: -Math.PI / 2,
      pitch: -0.25,
    });
    expect(outMinus).toEqual({ kind: 'sky' });

    // Camera outside the band aiming away from the ring also returns sky, never ground.
    const outside = surveyView(ctx, {
      pos: { ts0: 5, s: 0, u: halfW + 500, h: 10 },
      yaw: Math.PI / 2,
      pitch: -0.5,
    });
    expect(outside).toEqual({ kind: 'sky' });
  });

  it('wraps cleanly across s = 0 when surveying the arch forward and backward', () => {
    const { spec } = ringSpecFromName('survey-wrap', presets.small);
    const ctx = ringContext(spec);
    const lastTs0 = spec.circumferenceM / TILE_BASE_M - 1;

    // Standing cleanly above terrain just before s = 0 looking forward (+s) up at phi = 60 deg.
    const fwdGround = heightAt(ctx, lastTs0, 60, 0);
    const fwd = surveyView(ctx, {
      pos: { ts0: lastTs0, s: 60, u: 0, h: Math.max(0, fwdGround) + 500 },
      yaw: 0,
      pitch: Math.PI / 6,
    });
    expect(fwd.kind).toBe('arch');
    expect(fwd.sector).toBeDefined();
    expect(decodeSector(fwd.sector ?? '')).not.toBeNull();
    expect(fwd.material).toBeTypeOf('number');
    expect(fwd.distanceM).toBeCloseTo(spec.radiusM, -4); // 2 * R * sin(30 deg) = R

    // Standing cleanly above terrain just after s = 0 looking backward (-s) up at phi = 60 deg.
    const backGround = heightAt(ctx, 0, 4, 0);
    const back = surveyView(ctx, {
      pos: { ts0: 0, s: 4, u: 0, h: Math.max(0, backGround) + 500 },
      yaw: Math.PI,
      pitch: Math.PI / 6,
    });
    expect(back.kind).toBe('arch');
    expect(decodeSector(back.sector ?? '')).not.toBeNull();
    expect(back.distanceM).toBeCloseTo(spec.radiusM, -4);
  });

  it('ground hits match worldgen raycastGround distance, material and sector', () => {
    const { spec } = ringSpecFromName('amber-hollow', presets.great);
    const ctx = ringContext(spec);
    const groundH = heightAt(ctx, 100, 16, 0);
    const view = {
      pos: { ts0: 100, s: 16, u: 0, h: groundH + 50 },
      yaw: 0.3,
      pitch: -0.6,
    };

    const dir = viewDirection(view.yaw, view.pitch);
    const expected = raycastGround(ctx, view.pos, dir, groundSurveyRangeM(spec));
    expect(expected.hit).toBe(true);

    const res = surveyView(ctx, view);
    expect(res.kind).toBe('ground');
    expect(res.distanceM).toBeCloseTo(expected.distM, 9);
    expect(res.material).toBe(expected.material);
    expect(res.sector).toBe(
      sectorNameAt(spec, expected.pos.ts0 * TILE_BASE_M + expected.pos.s, expected.pos.u),
    );
    expect(decodeSector(res.sector ?? '')).not.toBeNull();
  });

  it('is auto-discovered by discoverSystems and emits a survey message on rising edge', () => {
    const names = discoverSystems().map((s) => s.name);
    expect(names).toContain('survey');
    expect(names.indexOf('player')).toBeLessThan(names.indexOf('survey'));

    const { spec } = ringSpecFromName('survey-sys', presets.orbital);
    const ctx = ringContext(spec);
    const w = createWorld(['fly']);
    // Aim up at the overhead arch (phi = 90 deg -> pitch = 45 deg), well above local terrain.
    const h0 = Math.max(0, heightAt(ctx, 10, 0, 0)) + 500;
    setRing(w, spec, { ts0: 10, s: 0, u: 0, h: h0 }, [0, Math.PI / 4]);
    const consumed = { x: 0, y: 0 };

    // First tick primes input without firing.
    stepWorld(w, [surveySystem], input(), consumed);
    expect(w.outbox).toHaveLength(0);

    // Rising edge of survey button emits one survey message.
    stepWorld(w, [surveySystem], input({ buttons: INPUT_BUTTONS.survey }), consumed);
    expect(w.outbox).toHaveLength(1);
    const msg = w.outbox[0];
    expect(msg?.type).toBe('survey');
    if (msg?.type === 'survey') {
      expect(msg.kind).toBe('arch');
      expect(msg.distanceM).toBeCloseTo(spec.radiusM * Math.SQRT2, -2);
      expect(decodeSector(msg.sector ?? '')).not.toBeNull();
    }

    // Holding survey button on subsequent tick does NOT emit again.
    w.outbox.length = 0;
    stepWorld(w, [surveySystem], input({ buttons: INPUT_BUTTONS.survey }), consumed);
    expect(w.outbox).toHaveLength(0);
  });

  it('normalises waterAt samples and hitPos across the s = 0 wrap seam (#581)', () => {
    const { spec } = ringSpecFromName('survey-water-wrap', presets.small);
    const ctx = ringContext(spec);
    const tiles = spec.circumferenceM / TILE_BASE_M;
    const lastTs0 = tiles - 1;
    const waterSurface = ctx.maxPossibleHeightM + 50;

    let calls = 0;
    let sawWrappedTile = false;
    const water = {
      waterAt(ts0: number, s: number, u: number) {
        calls++;
        expect(s).toBeGreaterThanOrEqual(0);
        expect(s).toBeLessThan(TILE_BASE_M);
        expect(ts0).toBeGreaterThanOrEqual(0);
        expect(ts0).toBeLessThan(tiles);
        if (ts0 === lastTs0) sawWrappedTile = true;
        // Put a lake strictly on the last tile before s = 0 (at least 10 m behind the camera).
        if (ts0 === lastTs0 && s <= TILE_BASE_M - 10 && Math.abs(u) < 50) {
          return {
            kind: 'lake' as const,
            surfaceM: waterSurface,
            depthM: 5,
            flowS: 0,
            flowU: 0,
          };
        }
        return { kind: 'none' as const, surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 };
      },
    };

    // Stand just past s = 0 (ts0 = 0, s = 4) looking anti-spinward (-s) across the seam.
    const out = surveyViewWithHit(
      ctx,
      { pos: { ts0: 0, s: 4, u: 0, h: waterSurface + 8 }, yaw: Math.PI, pitch: -0.35 },
      water,
    );
    expect(calls).toBeGreaterThan(0);
    expect(sawWrappedTile).toBe(true);
    expect(out.result.kind).toBe('ground');
    expect(out.result.water?.kind).toBe('lake');
    expect(out.hitPos).toBeDefined();
    expect(out.hitPos?.ts0).toBe(lastTs0);
    expect(out.hitPos?.s).toBeGreaterThanOrEqual(0);
    expect(out.hitPos?.s).toBeLessThan(TILE_BASE_M);
    expect(decodeSector(out.result.sector ?? '')).not.toBeNull();
  });

  it('rejects non-finite RingPos coordinates in intersectRingArch instead of returning NaN (#581)', () => {
    const { spec } = ringSpecFromName('survey-nan', presets.small);
    const dir = viewDirection(0, Math.PI / 4);
    expect(intersectRingArch(spec, { ts0: 0, s: 0, u: Number.NaN, h: 0 }, dir)).toBeNull();
    expect(intersectRingArch(spec, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, dir)).toBeNull();
    expect(intersectRingArch(spec, { ts0: 0, s: Number.NaN, u: 0, h: 0 }, dir)).toBeNull();
    expect(
      intersectRingArch(spec, { ts0: 0, s: 0, u: 0, h: Number.POSITIVE_INFINITY }, dir),
    ).toBeNull();
  });

  it('inspects overhead axis-line / track-sun segments and restores faulted relays (#264)', () => {
    const { spec: base } = ringSpecFromName('survey-art-264', presets.small);
    const degradedSpec = {
      ...base,
      light: {
        kind: 'artificial' as const,
        artificial: { kind: 'axis-line' as const, dayLengthS: 600, phase: 0, condition: 0.45 },
      },
    };
    const ctx = ringContext(degradedSpec);
    const h0 = Math.max(0, heightAt(ctx, 10, 0, 0)) + 200;
    const upHit = surveyView(
      ctx,
      { pos: { ts0: 10, s: 0, u: 0, h: h0 }, yaw: 0, pitch: Math.PI / 2 },
      null,
      null,
      { timeS: 10, repairedMask: 0 },
    );
    expect(upHit.kind).toBe('sky');
    expect(upHit.distanceM).toBeCloseTo(degradedSpec.radiusM * 0.28 - h0, -1);
    expect(upHit.artificial).toBeDefined();
    const segIdx = upHit.artificial?.segmentIndex ?? -1;
    expect(segIdx).toBeGreaterThanOrEqual(0);
    expect(segIdx).toBeLessThan(24);
    expect(upHit.artificial?.segmentNumber).toBe(segIdx + 1);
    expect(upHit.artificial?.conditionPct).toBe(45);
    expect(upHit.artificial?.repaired).toBe(false);

    // Sideways rimward ray misses the overhead axis spine cleanly.
    const miss = surveyView(ctx, {
      pos: { ts0: 10, s: 0, u: 0, h: h0 },
      yaw: Math.PI / 2,
      pitch: 0.4,
    });
    expect(miss.artificial).toBeUndefined();

    // Rimward relay repair clears a faulted segment back to nominal and resets on setRing.
    const deadSpec = {
      ...base,
      light: {
        kind: 'artificial' as const,
        artificial: { kind: 'track-sun' as const, dayLengthS: 600, phase: 0, condition: 0 },
      },
    };
    const w = createWorld(['fly']);
    setRing(w, deadSpec, { ts0: 10, s: 0, u: 0, h: h0 }, [0, Math.PI / 2]);
    expect(getArtificialRepairedMask(w)).toBe(0);

    const deadHit = surveyView(ringContext(deadSpec), w.view, null, null, {
      timeS: 0,
      repairedMask: getArtificialRepairedMask(w),
    });
    expect(deadHit.artificial?.fault).toBe('dead');
    const targetSeg = deadHit.artificial?.segmentIndex ?? 0;

    const relayPos = relaySubstationPosForSegment(deadSpec, targetSeg);
    expect(findRepairableRelayNear(deadSpec, relayPos, 0)).toBe(targetSeg);
    const { mask, changed } = repairArtificialSegment(w, targetSeg);
    expect(changed).toBe(true);
    expect((mask & (1 << targetSeg)) !== 0).toBe(true);
    expect(findRepairableRelayNear(deadSpec, relayPos, mask)).toBeNull();

    const repairedHit = surveyView(ringContext(deadSpec), w.view, null, null, {
      timeS: 0,
      repairedMask: getArtificialRepairedMask(w),
    });
    expect(repairedHit.artificial?.fault).toBe('nominal');
    expect(repairedHit.artificial?.health).toBe(1);
    expect(repairedHit.artificial?.repaired).toBe(true);

    // Ring switch resets repairs automatically.
    setRing(w, degradedSpec, { ts0: 10, s: 0, u: 0, h: h0 }, [0, Math.PI / 2]);
    expect(getArtificialRepairedMask(w)).toBe(0);

    // Survey tick looking down at a faulted rimward relay substation emits `artificialRepairs`.
    const relayWorld = createWorld(['fly']);
    setRing(relayWorld, deadSpec, { ts0: 0, s: 0, u: 0, h: h0 }, [0, -Math.PI / 2]);
    const deadSegPos = relaySubstationPosForSegment(deadSpec, targetSeg);
    const groundAtRelay = heightAt(
      ringContext(deadSpec),
      deadSegPos.ts0,
      deadSegPos.s,
      deadSegPos.u,
    );
    relayWorld.view.pos = { ...deadSegPos, h: groundAtRelay + 20 };
    relayWorld.view.pitch = -Math.PI / 2;
    const consumed = { x: 0, y: 0 };
    stepWorld(relayWorld, [surveySystem], input(), consumed, 1 / 60);
    stepWorld(
      relayWorld,
      [surveySystem],
      input({ buttons: INPUT_BUTTONS.survey }),
      consumed,
      1 / 60,
    );
    expect(getArtificialRepairedMask(relayWorld) & (1 << targetSeg)).toBe(1 << targetSeg);
    expect(relayWorld.outbox).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'survey', kind: 'ground' }),
        { v: 1, type: 'artificialRepairs', repairedMask: 1 << targetSeg },
      ]),
    );
  });

  it('guards non-finite view yaw/pitch/pos, radiusM=NaN/Infinity, and non-finite sectorCoordsAt inputs (#994)', () => {
    const { spec } = ringSpecFromName('survey-guards-994', presets.small);
    const ctx = ringContext(spec);

    expect(Number.isFinite(groundSurveyRangeM({ ...spec, radiusM: Number.NaN }))).toBe(true);
    expect(
      Number.isFinite(groundSurveyRangeM({ ...spec, radiusM: Number.POSITIVE_INFINITY })),
    ).toBe(true);

    expect(sectorCoordsAt(spec, Number.NaN, Number.NaN)).toEqual({ i: 0, j: 0 });
    expect(sectorCoordsAt({ ...spec, circumferenceM: 0 }, 10, 0)).toEqual({ i: 0, j: 0 });
    expect(decodeSector(sectorNameAt(spec, 0, Number.NaN))).not.toBeNull();
    expect(decodeSector(sectorNameAt(spec, Number.NaN, 0))).not.toBeNull();

    const dir = viewDirection(0, Math.PI / 4);
    expect(
      intersectRingArch(
        { ...spec, radiusM: Number.POSITIVE_INFINITY },
        { ts0: 0, s: 0, u: 0, h: 0 },
        dir,
      ),
    ).toBeNull();
    expect(intersectRingArch(spec, { ts0: 0, s: 0, u: 0, h: 0 }, dir, Number.NaN)).toBeNull();

    let badWaterCalled = false;
    const spyWater = {
      waterAt(ts0: number, s: number, u: number) {
        if (!Number.isFinite(ts0) || !Number.isFinite(s) || !Number.isFinite(u)) {
          badWaterCalled = true;
        }
        return { kind: 'none' as const, surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 };
      },
    };
    expect(
      surveyView(ctx, { pos: { ts0: 0, s: 0, u: 0, h: 10 }, yaw: Number.NaN, pitch: 0 }, spyWater),
    ).toEqual({ kind: 'sky' });
    expect(
      surveyView(ctx, { pos: { ts0: 0, s: 0, u: 0, h: 10 }, yaw: 0, pitch: Number.NaN }, spyWater),
    ).toEqual({ kind: 'sky' });
    expect(
      surveyView(
        ctx,
        { pos: { ts0: Number.NaN, s: 0, u: 0, h: 10 }, yaw: 0, pitch: -0.5 },
        spyWater,
      ),
    ).toEqual({ kind: 'sky' });
    expect(badWaterCalled).toBe(false);
  });

  it('guards non-finite artificial relay/survey inputs, rejects maxDistM=Infinity, and skips stub rings in surveySystem (#1653)', () => {
    const { spec: baseSpec } = ringSpecFromName('survey-art-1653', presets.small);
    const artSpec = {
      ...baseSpec,
      light: {
        kind: 'artificial' as const,
        artificial: { kind: 'axis-line' as const, dayLengthS: 86_400, phase: 0, condition: 0.4 },
      },
    };

    // 1. relaySubstationPosForSegment handles NaN/Infinity segmentIndex and degenerate ring geometry cleanly.
    const nanSeg = relaySubstationPosForSegment(artSpec, Number.NaN);
    expect(Number.isFinite(nanSeg.ts0)).toBe(true);
    expect(Number.isFinite(nanSeg.s)).toBe(true);
    expect(Number.isFinite(nanSeg.u)).toBe(true);
    const infRing = relaySubstationPosForSegment(
      { ...artSpec, circumferenceM: Number.NaN, widthM: Number.POSITIVE_INFINITY },
      Number.POSITIVE_INFINITY,
    );
    expect(Number.isFinite(infRing.ts0)).toBe(true);
    expect(Number.isFinite(infRing.s)).toBe(true);
    expect(Number.isFinite(infRing.u)).toBe(true);

    // 2. findRepairableRelayNear rejects maxDistM=Infinity, non-finite pos, and degenerate spec; handles NaN condition/mask.
    const farPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    expect(findRepairableRelayNear(artSpec, farPos, 0, Number.POSITIVE_INFINITY)).toBeNull();
    expect(
      findRepairableRelayNear(artSpec, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, 0, 120),
    ).toBeNull();
    expect(findRepairableRelayNear({ ...artSpec, circumferenceM: 0 }, farPos, 0, 120)).toBeNull();
    const sub0 = relaySubstationPosForSegment(artSpec, 0);
    expect(
      findRepairableRelayNear(
        {
          ...artSpec,
          light: {
            kind: 'artificial',
            artificial: { ...artSpec.light.artificial, condition: Number.NaN },
          },
        },
        sub0,
        Number.NaN,
        120,
      ),
    ).toBeNull();

    // 3. surveyViewWithHit sanitizes non-finite artificial.{timeS,repairedMask,toleranceOverR} cleanly.
    const artCtx = ringContext(artSpec);
    const skyRes = surveyViewWithHit(
      artCtx,
      { pos: { ts0: 0, s: 0, u: 0, h: 500 }, yaw: 0, pitch: Math.PI / 2 - 0.01 },
      null,
      null,
      { timeS: Number.NaN, repairedMask: Number.POSITIVE_INFINITY, toleranceOverR: Number.NaN },
    );
    expect(skyRes.result.kind).toBe('sky');
    if (skyRes.result.distanceM !== undefined) {
      expect(Number.isFinite(skyRes.result.distanceM)).toBe(true);
    }

    // 4. surveySystem skips partial/stub RingSpecs safely instead of throwing in sharedRingContext.
    const stubWorld = createWorld();
    setRing(
      stubWorld,
      {
        radiusM: 1_000_000,
        widthM: 100_000,
        circumferenceM: 6_283_185,
      } as unknown as typeof baseSpec,
      { ts0: 0, s: 0, u: 0, h: 10 },
      [0, 0],
    );
    const consumed = { x: 0, y: 0 };
    expect(() =>
      stepWorld(
        stubWorld,
        [surveySystem],
        input({ buttons: INPUT_BUTTONS.survey }),
        consumed,
        1 / 60,
      ),
    ).not.toThrow();
    expect(stubWorld.outbox).toEqual([]);
  });

  it('guards non-finite viewDirection, extreme R=1e200 & ts0=1e308 arch/survey overflow, and nullish inputs', () => {
    const { spec } = ringSpecFromName('survey-extreme-guards', presets.small);
    const ctx = ringContext(spec);

    expect(viewDirection(Number.NaN, 0)).toEqual([1, 0, 0]);
    expect(viewDirection(0, Number.POSITIVE_INFINITY)).toEqual([1, 0, 0]);

    // Nullish spec/pos/dir and extreme R=1e200 discriminant overflow return null cleanly.
    expect(
      intersectRingArch(null as unknown as typeof spec, { ts0: 0, s: 0, u: 0, h: 0 }, [1, 0, 0]),
    ).toBeNull();
    expect(intersectRingArch(spec, null as unknown as RingPos, [1, 0, 0])).toBeNull();
    expect(
      intersectRingArch(
        { ...spec, radiusM: 1e200 },
        { ts0: 0, s: 0, u: 0, h: 1e199 },
        viewDirection(0, Math.PI / 4),
      ),
    ).toBeNull();

    // Extreme ts0 = 1e308 wraps cleanly in intersectRingArch and surveyViewWithHit.
    const extremeHit = intersectRingArch(
      spec,
      { ts0: 1e308, s: 12, u: 0, h: 0 },
      viewDirection(0, Math.PI / 6),
    );
    expect(extremeHit).not.toBeNull();
    expect(Number.isFinite(extremeHit?.sNorm)).toBe(true);
    expect(Number.isFinite(extremeHit?.absSM)).toBe(true);

    expect(sectorCoordsAt(null as unknown as typeof spec, 0, 0)).toEqual({ i: 0, j: 0 });
    expect(groundSurveyRangeM(null as unknown as typeof spec)).toBeGreaterThan(0);

    // Nullish ctx/view or nullish waterAt return degrade cleanly to sky without crashing.
    expect(
      surveyViewWithHit(null as unknown as typeof ctx, {
        pos: { ts0: 0, s: 0, u: 0, h: 10 },
        yaw: 0,
        pitch: 0,
      }).result,
    ).toEqual({ kind: 'sky' });
    const nullWater = {
      waterAt: () =>
        null as unknown as ReturnType<NonNullable<Parameters<typeof surveyView>[2]>['waterAt']>,
    };
    const res = surveyView(
      ctx,
      { pos: { ts0: 1e308, s: 10, u: 0, h: 200 }, yaw: 0, pitch: -0.5 },
      nullWater,
    );
    expect(['ground', 'arch', 'sky']).toContain(res.kind);
  });

  it("reports sky through O'Neill Option B overhead glass skylight bays, snaps all 24 relays onto safe land, suppresses glass water & isolates throwing water providers", () => {
    const { spec: base } = ringSpecFromName('survey-optionb', presets.small);
    const oneillDefaulted = {
      ...base,
      ends: 'caps' as const,
      generator: 'oneill-banded-v1' as const,
      bands: undefined,
    };
    const oneillOptionA = {
      ...base,
      ends: 'caps' as const,
      generator: 'oneill-banded-v1' as const,
      bands: 1,
    };

    // 1. Canonical Option B band-pair normalization.
    expect(resolveSurveyOptionBBandPairs(base)).toBe(0);
    expect(resolveSurveyOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveSurveyOptionBBandPairs(oneillDefaulted)).toBe(3);
    expect(resolveSurveyOptionBBandPairs({ ...oneillDefaulted, bands: Number.NaN })).toBe(3);
    expect(resolveSurveyOptionBBandPairs({ ...oneillDefaulted, bands: 6 })).toBe(3);
    expect(resolveSurveyOptionBBandPairs({ ...oneillDefaulted, bands: 3 })).toBe(3);

    // 2. From center of Land Strip 0 (sNorm = 0.25 / 3):
    //    - Looking straight up (pitch = pi/2, phi = pi -> sNorm + 0.5 -> p = 0.75) hits transparent Glass Bay -> 'sky'!
    //    - Looking at phi = 120 deg (pitch = pi/3 -> sNorm + 1/3 -> p = 0.25) hits solid Land Strip 1 -> 'arch'!
    const ctx = ringContext(oneillDefaulted);
    const periodM = oneillDefaulted.circumferenceM / 3;
    const landAbsS = periodM * 0.25;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    const landS = landAbsS - landTs0 * TILE_BASE_M;
    const hHigh = Math.max(0, heightAt(ctx, landTs0, landS, 0)) + 500;
    const landPos: RingPos = { ts0: landTs0, s: landS, u: 0, h: hHigh };

    const throughGlass = surveyView(ctx, { pos: landPos, yaw: 0, pitch: Math.PI / 2 });
    expect(throughGlass).toEqual({ kind: 'sky' });
    expect(isSurveySNormOnOptionBWindow(oneillDefaulted, 0.25 / 3 + 0.5)).toBe(true);

    const ontoLandArch = surveyView(ctx, { pos: landPos, yaw: 0, pitch: Math.PI / 3 });
    expect(ontoLandArch.kind).toBe('arch');
    expect(isSurveySNormOnOptionBWindow(oneillDefaulted, 0.25 / 3 + 1 / 3)).toBe(false);

    // Option A cylinder (bands: 1) has solid arch all the way round, so zenith hits 'arch'.
    const optACtx = ringContext(oneillOptionA);
    expect(surveyView(optACtx, { pos: landPos, yaw: 0, pitch: Math.PI / 2 }).kind).toBe('arch');

    // 3. Water marching suppresses Option B glass-bay surface water (0 waterAt calls on glass) & isolates throwing waterAt.
    const glassAbsS = periodM * 0.75;
    const glassTs0 = Math.floor(glassAbsS / TILE_BASE_M);
    const glassS = glassAbsS - glassTs0 * TILE_BASE_M;
    const glassGroundH = heightAt(ctx, glassTs0, glassS, 0);
    let glassWaterCalls = 0;
    const glassWater = {
      waterAt() {
        glassWaterCalls++;
        return {
          kind: 'lake' as const,
          surfaceM: glassGroundH + 100,
          depthM: 20,
          flowS: 0,
          flowU: 0,
        };
      },
    };
    const glassDown = surveyView(
      ctx,
      {
        pos: { ts0: glassTs0, s: glassS, u: 0, h: glassGroundH + 10 },
        yaw: 0,
        pitch: -Math.PI / 2,
      },
      glassWater,
    );
    expect(glassDown.kind).toBe('ground');
    expect(glassDown.water).toBeUndefined();
    expect(glassWaterCalls).toBe(0);

    const throwingWater = {
      waterAt() {
        throw new Error('water provider boom');
      },
    };
    const landDown = surveyView(
      ctx,
      {
        pos: { ts0: landTs0, s: landS, u: 0, h: heightAt(ctx, landTs0, landS, 0) + 10 },
        yaw: 0,
        pitch: -Math.PI / 2,
      },
      throwingWater,
    );
    expect(landDown.kind).toBe('ground');
    expect(landDown.water).toBeUndefined();

    // 4. All 24 artificial-light rimward relay substations snap onto safe solid land strips on Option B cylinders.
    const oneillArt = {
      ...oneillDefaulted,
      light: {
        kind: 'artificial' as const,
        artificial: { kind: 'axis-line' as const, dayLengthS: 600, phase: 0, condition: 0.4 },
      },
    };
    for (let seg = 0; seg < 24; seg++) {
      const subPos = relaySubstationPosForSegment(oneillArt, seg);
      expect(
        isSurveyPosOnOptionBWindow(oneillArt, subPos, SURVEY_OPTION_B_WINDOW_MARGIN),
        `segment ${seg}`,
      ).toBe(false);
    }
    const sub5 = relaySubstationPosForSegment(oneillArt, 5);
    const tilesPerRing = oneillArt.circumferenceM / TILE_BASE_M;
    const hugeTs0Sub5: RingPos = {
      ts0: sub5.ts0 + tilesPerRing * 1_000_000,
      s: sub5.s,
      u: sub5.u,
      h: 0,
    };
    expect(findRepairableRelayNear(oneillArt, hugeTs0Sub5, 0, 120)).toBe(5);
    expect(relaySubstationPosForSegment(null as unknown as typeof oneillArt, 0)).toEqual({
      ts0: 0,
      s: 0,
      u: 0,
      h: 0,
    });
    expect(findRepairableRelayNear(null as unknown as typeof oneillArt, sub5, 0, 120)).toBeNull();

    // Zero-alloc land strip snap helper moves glass pos to safe land and leaves land pos unchanged.
    const snapped: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    expect(
      snapSurveyPosToLandStripInto(
        oneillDefaulted,
        { ts0: glassTs0, s: glassS, u: 0, h: 0 },
        snapped,
      ),
    ).toBe(true);
    expect(
      isSurveyPosOnOptionBWindow(oneillDefaulted, snapped, SURVEY_OPTION_B_WINDOW_MARGIN),
    ).toBe(false);
    expect(
      snapSurveyPosToLandStripInto(
        oneillDefaulted,
        { ts0: landTs0, s: landS, u: 0, h: 0 },
        snapped,
      ),
    ).toBe(false);
  });
});

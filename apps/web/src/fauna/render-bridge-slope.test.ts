// Serialization, versioning (v1 backward-compat + v2 sloped), worker MessagePort round-trip,
// and nonfinite/terrestrial-only guard tests for `apps/web/src/fauna/render-bridge*.ts` (#6522).
import type { RenderPass, RingKey, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  attachFaunaRenderBridge,
  createFaunaBatchPacker,
  createFaunaRenderSender,
  FAUNA_BRIDGE_VERSION_V1,
  FAUNA_BRIDGE_VERSION_V2,
  FAUNA_MAX_GROUND_SLOPE,
  type FaunaRenderBatch,
  type FaunaSpeciesRenderSpec,
  faunaBridgeMinByteLength,
  packFaunaBatchBuffer,
  unpackFaunaBatchBuffer,
} from './render-bridge.ts';

const MIXED_SPECIES: readonly FaunaSpeciesRenderSpec[] = [
  {
    id: 0,
    bodyPlan: 'grazer',
    bodyLengthM: 2.0,
    shoulderHeightM: 1.4,
    cruiseSpeedMps: 4.0,
    baseRgb: [0.3, 0.25, 0.2],
    accentRgb: [0.5, 0.4, 0.28],
  },
  {
    id: 1,
    bodyPlan: 'glider',
    bodyLengthM: 2.4,
    shoulderHeightM: 0.9,
    cruiseSpeedMps: 11.0,
    baseRgb: [0.22, 0.28, 0.36],
    accentRgb: [0.55, 0.54, 0.48],
  },
  {
    id: 2,
    bodyPlan: 'shoaler',
    bodyLengthM: 1.4,
    shoulderHeightM: 0.7,
    cruiseSpeedMps: 4.5,
    baseRgb: [0.14, 0.27, 0.34],
    accentRgb: [0.3, 0.52, 0.55],
  },
  {
    id: 3,
    bodyPlan: 'burrower',
    bodyLengthM: 1.0,
    shoulderHeightM: 0.55,
    cruiseSpeedMps: 2.8,
    baseRgb: [0.26, 0.22, 0.16],
    accentRgb: [0.46, 0.35, 0.22],
  },
  {
    id: 4,
    bodyPlan: 'construct',
    bodyLengthM: 2.0,
    shoulderHeightM: 1.2,
    cruiseSpeedMps: 3.0,
    baseRgb: [0.42, 0.4, 0.35],
    accentRgb: [0.18, 0.55, 0.58],
  },
];

function makeSampleBatch(
  count: number,
  withSlopes: boolean,
  rk: RingKey = 'ring:slope-test',
): FaunaRenderBatch {
  const ts0 = new Float64Array(count);
  const s = new Float32Array(count);
  const u = new Float64Array(count);
  const h = new Float32Array(count);
  const yawRad = new Float32Array(count);
  const velS = new Float32Array(count);
  const velU = new Float32Array(count);
  const gaitPhase = new Float32Array(count);
  const speciesId = new Uint16Array(count);
  const groundSlopeS = withSlopes ? new Float32Array(count) : undefined;
  const groundSlopeU = withSlopes ? new Float32Array(count) : undefined;

  for (let i = 0; i < count; i++) {
    ts0[i] = 100 + i;
    s[i] = (i * 7.25) % 64;
    u[i] = (i - 2) * 3.5;
    h[i] = 12 + i * 0.4;
    yawRad[i] = (i - 2) * 0.6;
    velS[i] = 2.0;
    velU[i] = 0.5;
    gaitPhase[i] = (i * 0.8) % (Math.PI * 2);
    speciesId[i] = i % MIXED_SPECIES.length;
    if (groundSlopeS && groundSlopeU) {
      groundSlopeS[i] = 0.176327; // tan(10 deg)
      groundSlopeU[i] = -0.087489; // -tan(5 deg)
    }
  }
  return {
    ringKey: rk,
    count,
    ts0,
    s,
    u,
    h,
    yawRad,
    velS,
    velU,
    gaitPhase,
    speciesId,
    species: MIXED_SPECIES,
    ...(groundSlopeS && groundSlopeU ? { groundSlopeS, groundSlopeU } : {}),
  };
}

describe('fauna/render-bridge versioning & slope serialization (#6522)', () => {
  it('preserves v1 42 B/creature buffers with flat fallback and packs/unpacks aligned v2 buffers across odd & even counts', () => {
    for (const count of [0, 1, 2, 3, 5, 7, 192]) {
      const legacyBatch = makeSampleBatch(count, false);
      const v1Buf = packFaunaBatchBuffer(legacyBatch);
      expect(v1Buf.byteLength).toBe((count * 42 + 7) & ~7);

      // Unpack with omitted version AND explicit version: 1 -> flat fallback (no slope arrays).
      for (const ver of [undefined, FAUNA_BRIDGE_VERSION_V1]) {
        const unpackedV1 = unpackFaunaBatchBuffer(
          'ring:slope-test',
          count,
          v1Buf,
          MIXED_SPECIES,
          ver,
        );
        expect(unpackedV1).not.toBeNull();
        expect(unpackedV1?.count).toBe(count);
        expect(unpackedV1?.groundSlopeS).toBeUndefined();
        expect(unpackedV1?.groundSlopeU).toBeUndefined();
      }

      // V2 packs 4-byte-aligned trailing slopes even when count is odd (e.g. count=1, 3, 5, 7).
      const slopedBatch = makeSampleBatch(count, true);
      const v2Buf = packFaunaBatchBuffer(slopedBatch);
      expect(v2Buf.byteLength).toBe(
        (faunaBridgeMinByteLength(count, FAUNA_BRIDGE_VERSION_V2) + 7) & ~7,
      );

      const unpackedV2 = unpackFaunaBatchBuffer(
        'ring:slope-test',
        count,
        v2Buf,
        MIXED_SPECIES,
        FAUNA_BRIDGE_VERSION_V2,
      );
      expect(unpackedV2).not.toBeNull();
      expect(unpackedV2?.groundSlopeS?.length).toBe(count);
      expect(unpackedV2?.groundSlopeU?.length).toBe(count);
      for (let i = 0; i < count; i++) {
        const plan = MIXED_SPECIES[i % MIXED_SPECIES.length]?.bodyPlan;
        const terrestrial = plan === 'grazer' || plan === 'burrower' || plan === 'construct';
        if (terrestrial) {
          expect(unpackedV2?.groundSlopeS?.[i]).toBeCloseTo(0.176327, 5);
          expect(unpackedV2?.groundSlopeU?.[i]).toBeCloseTo(-0.087489, 5);
        } else {
          // Glider & shoaler always zeroed.
          expect(unpackedV2?.groundSlopeS?.[i]).toBe(0);
          expect(unpackedV2?.groundSlopeU?.[i]).toBe(0);
        }
      }
    }
  });

  it('rejects unknown bridge versions, truncated v2 buffers, and sanitizes nonfinite/oversized slopes in both directions', () => {
    const batch = makeSampleBatch(5, true);
    const slopeS = batch.groundSlopeS;
    const slopeU = batch.groundSlopeU;
    if (!slopeS || !slopeU) throw new Error('expected sloped sample batch');
    // Inject nonfinite and oversized values into terrestrial slots and non-zero into airborne/aquatic.
    slopeS[0] = Number.NaN;
    slopeU[0] = 0.2;
    slopeS[1] = 0.5; // glider -> must be zeroed
    slopeU[1] = 0.5;
    slopeS[2] = -0.4; // shoaler -> must be zeroed
    slopeU[2] = 0.3;
    slopeS[3] = 3.0; // burrower steep cliff -> radially clamped to (0.6, 0.8)
    slopeU[3] = 4.0;
    slopeS[4] = Number.POSITIVE_INFINITY; // construct nonfinite -> 0
    slopeU[4] = 0.1;

    const v2Buf = packFaunaBatchBuffer(batch, FAUNA_BRIDGE_VERSION_V2);
    const unpacked = unpackFaunaBatchBuffer(
      'ring:slope-test',
      5,
      v2Buf,
      MIXED_SPECIES,
      FAUNA_BRIDGE_VERSION_V2,
    );
    expect(unpacked?.groundSlopeS?.[0]).toBe(0);
    expect(unpacked?.groundSlopeU?.[0]).toBe(0);
    expect(unpacked?.groundSlopeS?.[1]).toBe(0);
    expect(unpacked?.groundSlopeU?.[1]).toBe(0);
    expect(unpacked?.groundSlopeS?.[2]).toBe(0);
    expect(unpacked?.groundSlopeU?.[2]).toBe(0);
    expect(unpacked?.groundSlopeS?.[3]).toBeCloseTo(0.6, 5);
    expect(unpacked?.groundSlopeU?.[3]).toBeCloseTo(0.8, 5);
    expect(
      Math.hypot(unpacked?.groundSlopeS?.[3] ?? 0, unpacked?.groundSlopeU?.[3] ?? 0),
    ).toBeCloseTo(FAUNA_MAX_GROUND_SLOPE, 5);
    expect(unpacked?.groundSlopeS?.[4]).toBe(0);
    expect(unpacked?.groundSlopeU?.[4]).toBe(0);

    // Tamper directly with raw buffer before unpacking (simulating untrusted worker buffer).
    const tampered = v2Buf.slice(0);
    const slopeOffset = (5 * 42 + 3) & ~3;
    new Float32Array(tampered, slopeOffset, 5).set([
      Number.NaN,
      0.9,
      0.9,
      6.0,
      Number.NEGATIVE_INFINITY,
    ]);
    new Float32Array(tampered, slopeOffset + 20, 5).set([0.1, 0.9, 0.9, 8.0, 0.2]);
    const safe = unpackFaunaBatchBuffer(
      'ring:slope-test',
      5,
      tampered,
      MIXED_SPECIES,
      FAUNA_BRIDGE_VERSION_V2,
    );
    expect(safe?.groundSlopeS?.[0]).toBe(0);
    expect(safe?.groundSlopeS?.[1]).toBe(0);
    expect(safe?.groundSlopeS?.[2]).toBe(0);
    expect(safe?.groundSlopeS?.[3]).toBeCloseTo(0.6, 5);
    expect(safe?.groundSlopeU?.[3]).toBeCloseTo(0.8, 5);
    expect(safe?.groundSlopeS?.[4]).toBe(0);

    // Truncated v2 buffer (only v1 bytes) fails closed.
    const v1Buf = packFaunaBatchBuffer(batch, FAUNA_BRIDGE_VERSION_V1);
    expect(
      unpackFaunaBatchBuffer('ring:slope-test', 5, v1Buf, MIXED_SPECIES, FAUNA_BRIDGE_VERSION_V2),
    ).toBeNull();
    // Unknown / invalid versions fail closed.
    for (const badVer of [0, 3, 99, Number.NaN, '2', null]) {
      expect(unpackFaunaBatchBuffer('ring:slope-test', 5, v2Buf, MIXED_SPECIES, badVer)).toBeNull();
    }
  });

  it('supports legacy 9-array and sloped 11-array createFaunaBatchPacker and full MessageChannel worker handoff', async () => {
    const spec = ringSpecFromName('amber-hollow').spec;
    const packer = createFaunaBatchPacker(16);
    const baseSrc = {
      ts0: new Float64Array([10, 10, 10]),
      s: new Float32Array([12, 14, 16]),
      u: new Float64Array([0, 2, -2]),
      h: new Float32Array([15, 35, 15]),
      yawRad: new Float32Array([0, 0.5, 1.2]),
      velS: new Float32Array([2, 8, 1]),
      velU: new Float32Array([0, 1, 1]),
      gaitPhase: new Float32Array([0.1, 0.2, 0.3]),
      speciesId: new Uint16Array([0, 1, 3]), // grazer, glider, burrower
    };

    // Legacy 9-array source -> omits slopes (v1 flat fallback).
    const legacyPacked = packer.pack('ring:worker', 3, baseSrc, MIXED_SPECIES, spec);
    expect(legacyPacked.groundSlopeS).toBeUndefined();
    expect(legacyPacked.groundSlopeU).toBeUndefined();

    // Sloped 11-array source -> preserves sanitized terrestrial slopes and zeroes glider.
    const slopedPacked = packer.pack(
      'ring:worker',
      3,
      {
        ...baseSrc,
        groundSlopeS: new Float32Array([0.176327, 0.5, Number.NaN]),
        groundSlopeU: new Float32Array([-0.087489, 0.4, 0.2]),
      },
      MIXED_SPECIES,
      spec,
    );
    expect(slopedPacked.groundSlopeS?.[0]).toBeCloseTo(0.176327, 5);
    expect(slopedPacked.groundSlopeU?.[0]).toBeCloseTo(-0.087489, 5);
    expect(slopedPacked.groundSlopeS?.[1]).toBe(0);
    expect(slopedPacked.groundSlopeU?.[1]).toBe(0);
    expect(slopedPacked.groundSlopeS?.[2]).toBe(0);
    expect(slopedPacked.groundSlopeU?.[2]).toBe(0);

    // Worker MessageChannel round-trip for v1, v2, and malformed setBatch rejection.
    const channel = new MessageChannel();
    const listeners = new Set<(ev: MessageEvent) => void>();
    const fakeScope = {
      addEventListener: (type: string, fn: (ev: MessageEvent) => void) => {
        if (type === 'message') listeners.add(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;

    const received: Array<FaunaRenderBatch | null> = [];
    const fakePass: RenderPass & { setFaunaBatch(b: FaunaRenderBatch | null): void } = {
      name: 'fauna',
      order: 250,
      setFaunaBatch(b) {
        received.push(b);
      },
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };

    const hooks = attachFaunaRenderBridge(fakeScope);
    hooks.onPasses?.([fakePass], spec);
    for (const fn of listeners) {
      fn({ data: { __arcwardFaunaPort: true, port: channel.port2 } } as MessageEvent);
    }

    const rk = ringKey(spec);
    const sender = createFaunaRenderSender(channel.port1);
    // 1. Send v1 (no slopes).
    sender.send(makeSampleBatch(3, false, rk));
    await vi.waitFor(() => expect(received.some((b) => b?.ringKey === rk)).toBe(true));
    const v1Recv = received.at(-1);
    expect(v1Recv?.groundSlopeS).toBeUndefined();

    // 2. Send v2 (with slopes).
    const v2Send = makeSampleBatch(3, true, rk);
    sender.send(v2Send);
    await vi.waitFor(() => expect(received.at(-1)?.groundSlopeS).toBeDefined());
    const v2Recv = received.at(-1);
    expect(v2Recv?.groundSlopeS?.[0]).toBeCloseTo(0.176327, 5);
    expect(v2Recv?.groundSlopeU?.[0]).toBeCloseTo(-0.087489, 5);
    expect(v2Recv?.groundSlopeS?.[1]).toBe(0); // glider
    expect(v2Recv?.groundSlopeS?.[2]).toBe(0); // shoaler

    // 3. Direct legacy v1 message without `version` field still unpacks cleanly.
    const rawV1Buf = packFaunaBatchBuffer(makeSampleBatch(2, false, rk), FAUNA_BRIDGE_VERSION_V1);
    channel.port1.postMessage(
      {
        type: 'setBatchPacked',
        ringKey: rk,
        count: 2,
        buffer: rawV1Buf,
      },
      [rawV1Buf],
    );
    await vi.waitFor(() => expect(received.at(-1)?.count).toBe(2));
    expect(received.at(-1)?.groundSlopeS).toBeUndefined();

    // 4. Malformed setBatch with undersized groundSlopeS is rejected cleanly.
    const countBefore = received.length;
    channel.port1.postMessage({
      type: 'setBatch',
      batch: {
        ...makeSampleBatch(3, false, rk),
        groundSlopeS: new Float32Array(1),
        groundSlopeU: new Float32Array(3),
      },
    });
    // Follow with a valid sentinel batch so we wait deterministically on MessagePort order.
    channel.port1.postMessage({
      type: 'setBatch',
      batch: makeSampleBatch(1, true, rk),
    });
    await vi.waitFor(() => expect(received.length).toBe(countBefore + 1));
    expect(received.at(-1)?.count).toBe(1);

    sender.close();
    channel.port2.close();
  });
});

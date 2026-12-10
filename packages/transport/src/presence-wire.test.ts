// Deterministic tests for the 44-byte binary pose wire codec and MP3 interest-management selector.
import { describe, expect, it } from 'vitest';
import {
  decodePosePacket,
  encodePosePacket,
  INTEREST_FAR_HZ,
  INTEREST_MID_HZ,
  INTEREST_NEAR_HZ,
  POSE_MAX_VEL_MPS,
  POSE_PACKET_BYTES,
  POSE_PACKET_VERSION,
  type PoseEmote,
  type PoseLocomotionMode,
  type PosePacket,
  posePacketFromJson,
  posePacketToJson,
  poseSendIntervalMs,
  poseSendRateHz,
  selectPresenceInterest,
} from './presence-wire.ts';

function samplePose(over: Partial<PosePacket> = {}): PosePacket {
  return {
    actorKind: 'human',
    mode: 'walk',
    emote: 'none',
    entityId: 42,
    simTick: 123_456,
    sRegionM: 1_536.1259765625,
    uRegionM: -412.25,
    h: 88.5,
    yawRad: 1.25,
    pitchRad: -0.35,
    vxMps: 9.5,
    vyMps: -2.15,
    vzMps: 0.4,
    rs: 1024,
    ru: -7,
    ...over,
  };
}

describe('presence-wire 44-byte binary pose codec', () => {
  it('round-trips every actorKind, locomotion mode, emote, f64 sRegionM, quantized angles/vel, and region coords in exactly 44 bytes', () => {
    const modes: readonly PoseLocomotionMode[] = [
      'walk',
      'glide',
      'flycycle',
      'ship',
      'fly',
      'swim',
    ];
    const emotes: readonly PoseEmote[] = ['none', 'wave', 'rally', 'survey'];

    for (const actorKind of ['human', 'agent'] as const) {
      for (const mode of modes) {
        for (const emote of emotes) {
          const input = samplePose({
            actorKind,
            mode,
            emote,
            entityId: actorKind === 'agent' ? 65_535 : 0,
            simTick: actorKind === 'agent' ? 0xffff_ffff : 0,
            vxMps: mode === 'ship' ? 900.0 : 4.0,
            rs: -123_456,
            ru: 789_012,
          });
          const bytes = encodePosePacket(input);
          expect(bytes.byteLength).toBe(POSE_PACKET_BYTES);

          const decoded = decodePosePacket(bytes);
          expect(decoded.version).toBe(POSE_PACKET_VERSION);
          expect(decoded.actorKind).toBe(actorKind);
          expect(decoded.mode).toBe(mode);
          expect(decoded.emote).toBe(emote);
          expect(decoded.entityId).toBe(input.entityId);
          expect(decoded.simTick).toBe(input.simTick);
          expect(decoded.sRegionM).toBe(input.sRegionM);
          expect(decoded.uRegionM).toBeCloseTo(input.uRegionM, 4);
          expect(decoded.h).toBeCloseTo(input.h, 4);
          expect(decoded.yawRad).toBeCloseTo(input.yawRad, 3);
          expect(decoded.pitchRad).toBeCloseTo(input.pitchRad, 3);
          expect(decoded.vxMps).toBeCloseTo(input.vxMps, 2);
          expect(decoded.vyMps).toBeCloseTo(input.vyMps, 2);
          expect(decoded.vzMps).toBeCloseTo(input.vzMps, 2);
          expect(decoded.rs).toBe(input.rs);
          expect(decoded.ru).toBe(input.ru);
        }
      }
    }
  });

  it('supports zero-alloc offset Uint8Array slices, ArrayBuffer decoding, and JSON mirrors', () => {
    const backing = new Uint8Array(64);
    const slice = backing.subarray(8, 8 + POSE_PACKET_BYTES);
    const encoded = encodePosePacket(
      samplePose({ actorKind: 'agent', yawRad: 3 * Math.PI }),
      slice,
    );
    expect(encoded.buffer).toBe(backing.buffer);
    expect(encoded.byteOffset).toBe(8);
    expect(encoded.byteLength).toBe(POSE_PACKET_BYTES);

    const fromSlice = decodePosePacket(slice);
    expect(fromSlice.actorKind).toBe('agent');
    expect(Math.abs(fromSlice.yawRad)).toBeCloseTo(Math.PI, 3);

    const exactCopy = slice.slice().buffer;
    expect(decodePosePacket(exactCopy)).toEqual(fromSlice);

    const jsonMirror = posePacketToJson(samplePose({ vxMps: 5_000 }));
    expect(jsonMirror.vxMps).toBeCloseTo(POSE_MAX_VEL_MPS, 1);
    expect(posePacketFromJson(jsonMirror)).toEqual(jsonMirror);
  });

  it('rejects non-finite values, out-of-range ids, corrupt lengths, unknown versions, and invalid enum bits', () => {
    expect(() => encodePosePacket(samplePose({ sRegionM: Number.NaN }))).toThrow(RangeError);
    expect(() => encodePosePacket(samplePose({ uRegionM: Number.POSITIVE_INFINITY }))).toThrow(
      RangeError,
    );
    expect(() => encodePosePacket(samplePose({ h: 1e300 }))).toThrow(RangeError);
    expect(() => encodePosePacket(samplePose({ yawRad: Number.NaN }))).toThrow(RangeError);
    expect(() => encodePosePacket(samplePose({ vxMps: Number.NEGATIVE_INFINITY }))).toThrow(
      RangeError,
    );
    expect(() => encodePosePacket(samplePose({ entityId: -1 }))).toThrow(RangeError);
    expect(() => encodePosePacket(samplePose({ entityId: 65_536 }))).toThrow(RangeError);
    expect(() => encodePosePacket(samplePose({ simTick: -5 }))).toThrow(RangeError);
    expect(() => encodePosePacket(samplePose({ version: 2 }))).toThrow(RangeError);
    expect(() => encodePosePacket(samplePose({ actorKind: 'bot' as unknown as 'human' }))).toThrow(
      RangeError,
    );
    expect(() => encodePosePacket(samplePose(), new Uint8Array(10))).toThrow(RangeError);

    expect(() => decodePosePacket(new Uint8Array(43))).toThrow(RangeError);
    expect(() => decodePosePacket(new Uint8Array(45))).toThrow(RangeError);

    // Corrupt version nibble
    const badVer = encodePosePacket(samplePose());
    badVer[0] = ((badVer[0] ?? 0) & 0xf0) | 7;
    expect(() => decodePosePacket(badVer)).toThrow(/unsupported packet version/);

    // Corrupt mode bits (id 7 is undefined)
    const badMode = encodePosePacket(samplePose());
    badMode[0] = ((badMode[0] ?? 0) & 0x1f) | (7 << 5);
    expect(() => decodePosePacket(badMode)).toThrow(/unknown mode/);

    // Corrupt emote bits (id 9 is undefined)
    const badEmote = encodePosePacket(samplePose());
    badEmote[1] = 9;
    expect(() => decodePosePacket(badEmote)).toThrow(/unknown emote/);

    // Corrupt f64 sRegionM to NaN
    const badFloat = encodePosePacket(samplePose());
    new DataView(badFloat.buffer).setFloat64(8, Number.NaN, true);
    expect(() => decodePosePacket(badFloat)).toThrow(/non-finite/);
  });

  it('assigns MP3 interest-management tiers (16 @ 10Hz, 17..32 @ 2Hz, >32 @ 0.5Hz) and honors hideAgents + idle hibernation', () => {
    const candidates = Array.from({ length: 40 }, (_, i) => ({
      entityId: 100 + i,
      distM: (40 - i) * 10,
      actorKind: i % 4 === 0 ? ('agent' as const) : ('human' as const),
    }));
    // Inject invalid entries that must be ignored cleanly.
    candidates.push(
      { entityId: -1, distM: 1, actorKind: 'human' },
      { entityId: 999, distM: Number.NaN, actorKind: 'human' },
    );

    const all = selectPresenceInterest(candidates);
    expect(all.length).toBe(40);
    // Sorted ascending by distM.
    expect(all[0]?.distM).toBe(10);
    expect(all[39]?.distM).toBe(400);

    // Ranks 0..15 -> near @ 10 Hz
    for (let i = 0; i < 16; i++) {
      expect(all[i]?.tier).toBe('near');
      expect(all[i]?.hz).toBe(INTEREST_NEAR_HZ);
      expect(all[i]?.intervalMs).toBe(100);
    }
    // Ranks 16..31 -> mid @ 2 Hz
    for (let i = 16; i < 32; i++) {
      expect(all[i]?.tier).toBe('mid');
      expect(all[i]?.hz).toBe(INTEREST_MID_HZ);
      expect(all[i]?.intervalMs).toBe(500);
    }
    // Ranks 32..39 -> far @ 0.5 Hz
    for (let i = 32; i < 40; i++) {
      expect(all[i]?.tier).toBe('far');
      expect(all[i]?.hz).toBe(INTEREST_FAR_HZ);
      expect(all[i]?.intervalMs).toBe(2000);
    }

    // Human sovereignty toggle excludes all agents cleanly.
    const humansOnly = selectPresenceInterest(candidates, { hideAgents: true });
    expect(humansOnly.length).toBe(30);
    expect(humansOnly.every((a) => a.actorKind === 'human')).toBe(true);

    // Local pose send rates (walk 10 Hz, craft 15 Hz, idle 0 Hz -> DO hibernates).
    expect(poseSendRateHz('walk', false)).toBe(10);
    expect(poseSendIntervalMs('walk', false)).toBe(100);
    expect(poseSendRateHz('flycycle', false)).toBe(15);
    expect(poseSendRateHz('ship', false)).toBe(15);
    expect(poseSendIntervalMs('ship', false)).toBe(67);
    expect(poseSendRateHz('ship', true)).toBe(0);
    expect(poseSendIntervalMs('walk', true)).toBeNull();
  });

  it('decodes offset DataView/Int8Array views, normalizes -0 coords, deduplicates entityIds, and guards nullish/array inputs', () => {
    const backing = new ArrayBuffer(64);
    const outSlice = new Uint8Array(backing, 8, POSE_PACKET_BYTES);
    const input = samplePose({ sRegionM: -0, uRegionM: -0, h: -0 });
    encodePosePacket(input, outSlice);
    // Repeated encode into the same target slice reuses the cached DataView cleanly.
    encodePosePacket(input, outSlice);

    const dv = new DataView(backing, 8, POSE_PACKET_BYTES);
    const i8 = new Int8Array(backing, 8, POSE_PACKET_BYTES);
    const fromDv = decodePosePacket(dv);
    const fromI8 = decodePosePacket(i8);
    expect(fromDv).toEqual(fromI8);
    expect(Object.is(fromDv.sRegionM, 0)).toBe(true);
    expect(Object.is(fromDv.uRegionM, 0)).toBe(true);
    expect(Object.is(fromDv.h, 0)).toBe(true);

    // Rejects arrays and undersized DataView / non-buffer inputs cleanly.
    expect(() => encodePosePacket([] as unknown as PosePacket)).toThrow(RangeError);
    expect(() => decodePosePacket(new DataView(backing, 0, 40))).toThrow(RangeError);
    expect(() => decodePosePacket(null as unknown as Uint8Array)).toThrow(RangeError);

    // Deduplicates duplicate entityId candidates keeping the closest distance, and tolerates nullish opts.
    const dedup = selectPresenceInterest(
      [
        { entityId: 7, distM: 250, actorKind: 'human' },
        { entityId: 7, distM: 12, actorKind: 'human' },
        { entityId: 7, distM: 90, actorKind: 'human' },
        { entityId: 8, distM: 50, actorKind: 'agent' },
      ],
      null as never,
    );
    expect(dedup.length).toBe(2);
    expect(dedup[0]?.entityId).toBe(7);
    expect(dedup[0]?.distM).toBe(12);
    expect(dedup[1]?.entityId).toBe(8);
  });
});

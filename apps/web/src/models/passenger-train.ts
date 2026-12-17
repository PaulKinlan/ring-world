import type { RingPos, RingSpec } from '@arcward/core';
import { onPlatformMotion, type PlatformService } from '../transit/platform.ts';
import { type ModelFixture, safeModelSiteDeltaS } from './packer.ts';

/** One reversible pair on the inward side of the departures board. Model
 * positions are local offsets like the air terminal (packer wraps delta S). */
export function createPassengerTrain(app?: object) {
  let anchor: RingPos | undefined;
  let pair: ModelFixture[] = [];
  let arch: ModelFixture;
  const batch: ModelFixture[] = [];
  return (
    spec: RingSpec,
    camera: RingPos,
    other: readonly ModelFixture[],
    service?: PlatformService,
    repack?: () => void,
  ): readonly ModelFixture[] => {
    if (app) onPlatformMotion(app);
    if (!service) return other;
    const { station, timetable, ride, reducedMotion } = service;
    const pos = station.surfacePos;
    const distance = Math.hypot(
      safeModelSiteDeltaS(camera, pos, spec.circumferenceM),
      camera.u - pos.u,
      camera.h - pos.h,
    );
    if (!(distance < 140)) return other;
    if (anchor !== pos) {
      anchor = pos;
      // Board at ±3 m sits beneath the near canopy (x=4.45, z=4.35).
      // Leave the station centre clear for the arrival teleport.
      arch = {
        modelKind: 'station',
        modelId: 'station/maglev-portal-arch',
        pos: { ...pos, s: pos.s - 4.35, u: pos.u + (pos.u > 0 ? -7.45 : 7.45) },
        seed: station.nameSeed,
        scale: 1,
        yawRad: 0,
      };
      pair = [0, Math.PI].map((yawRad) => ({
        modelKind: 'craft',
        modelId: 'craft/maglev-transit-car',
        pos: { ...arch.pos, h: pos.h + 0.62 }, // top of the induction rails
        seed: station.nameSeed,
        scale: 1,
        yawRad,
      }));
    }
    batch.length = 0;
    batch.push(...other, arch);
    arch.visibility = Math.min(1, (140 - distance) / 20);
    let travel = 0;
    if (ride) {
      // Boarding is on demand. The accepted ride supersedes the idle cycle.
      if (reducedMotion || ride.progress >= 0.08) return batch;
      travel = (ride.direction === 'antispin' ? -1 : 1) * (ride.progress / 0.08);
    } else if (!timetable.doorsOpen) {
      if (reducedMotion || timetable.boardingPhase === 'in-transit') return batch;
      travel =
        timetable.boardingPhase === 'approaching'
          ? timetable.boardingProgress - 1
          : timetable.boardingProgress;
    }
    if (travel !== 0 && app) onPlatformMotion(app, repack);
    for (const car of pair) {
      // Bellows meet at z=0; the doors at ±3.26 m line up with the decks.
      car.pos.s = arch.pos.s + (car.yawRad === 0 ? 5.7 : -5.7) + 28 * travel * Math.abs(travel);
      car.visibility = arch.visibility * Math.min(1, (1 - Math.abs(travel)) * 4);
      batch.push(car);
    }
    return batch;
  };
}

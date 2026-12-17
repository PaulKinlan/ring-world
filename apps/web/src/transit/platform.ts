import type { RingSpec } from '@arcward/core';
import type { TransitStation } from '@arcward/worldgen';
import type { UiTransitActiveRide } from './contract.ts';
import type { WebTransitTimetableSample } from './relay-bridge.ts';

// Private link between independently lazy flags. Never trust DOM panel events for
// placement; the coordinator already resolved the generator, relay and ride.
export interface PlatformService {
  station: TransitStation;
  timetable: Readonly<WebTransitTimetableSample>;
  reducedMotion: boolean;
  ride: Pick<UiTransitActiveRide, 'progress' | 'direction'> | null;
}

const platforms = new WeakMap<object, PlatformService & { spec: RingSpec }>();

/** Signed fraction of the platform approach/departure; null when offstage. */
export function platformTravel({ ride, reducedMotion, timetable }: PlatformService): number | null {
  // Boarding is on demand. The accepted ride supersedes the idle cycle.
  if (ride) {
    if (reducedMotion || ride.progress >= 0.08) return null;
    return (ride.direction === 'antispin' ? -1 : 1) * (ride.progress / 0.08);
  }
  if (timetable.doorsOpen) return 0;
  if (reducedMotion || timetable.boardingPhase === 'in-transit') return null;
  return timetable.boardingPhase === 'approaching'
    ? timetable.boardingProgress - 1
    : timetable.boardingProgress;
}

// Repack from the last site sweep only during a nearby approach or departure.
// The transit poll supplies the cadence; no second timer or animation loop.
const moving = new WeakMap<object, { repack: () => void; travel: number | null }>();
export function onPlatformMotion(app: object, repack?: () => void, travel: number | null = null) {
  if (repack) moving.set(app, { repack, travel });
  else moving.delete(app);
}

export function publishPlatform(app: object, service?: PlatformService & { spec: RingSpec }) {
  if (service) platforms.set(app, service);
  else platforms.delete(app);
  const observer = moving.get(app);
  if (observer && (!service || observer.travel !== platformTravel(service))) {
    moving.delete(app);
    observer.repack();
  }
}

export function currentPlatform(app: object, spec: RingSpec) {
  const current = platforms.get(app);
  return current?.spec === spec ? current : undefined;
}

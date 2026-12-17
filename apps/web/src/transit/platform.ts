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

// Repack from the last site sweep only during a nearby approach or departure.
// The transit poll supplies the cadence; no second timer or animation loop.
const moving = new WeakMap<object, () => void>();
export function onPlatformMotion(app: object, repack?: () => void) {
  if (repack) moving.set(app, repack);
  else moving.delete(app);
}

export function publishPlatform(app: object, service?: PlatformService & { spec: RingSpec }) {
  if (service) platforms.set(app, service);
  else platforms.delete(app);
  const repack = moving.get(app);
  if (repack) {
    moving.delete(app);
    repack();
  }
}

export function currentPlatform(app: object, spec: RingSpec) {
  const current = platforms.get(app);
  return current?.spec === spec ? current : undefined;
}

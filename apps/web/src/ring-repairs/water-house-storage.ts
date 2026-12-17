import { type RingRepairStorage, storageKeyFor } from './model.ts';

function waterHouseStorageKey(ringKey: string): string {
  return `${storageKeyFor(ringKey)}:water-house`;
}

interface WaterHousePersistedState {
  readonly scanned: boolean;
  readonly audioCued: boolean;
}

export function loadWaterHouseState(
  storage: RingRepairStorage | null,
  ringKey: string,
): WaterHousePersistedState {
  const empty: WaterHousePersistedState = { scanned: false, audioCued: false };
  if (!storage || !ringKey) return empty;
  try {
    const raw = storage.getItem(waterHouseStorageKey(ringKey));
    if (!raw) return empty;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    const rec = parsed as Record<string, unknown>;
    return {
      scanned: Object.hasOwn(rec, 'scanned') && rec.scanned === true,
      audioCued: Object.hasOwn(rec, 'audioCued') && rec.audioCued === true,
    };
  } catch {
    return empty;
  }
}

export function saveWaterHouseState(
  storage: RingRepairStorage | null,
  ringKey: string,
  state: WaterHousePersistedState,
): void {
  if (!storage || !ringKey) return;
  try {
    storage.setItem(
      waterHouseStorageKey(ringKey),
      JSON.stringify({ scanned: state.scanned, audioCued: state.audioCued }),
    );
  } catch {
    // Denied/private/full storage must never block water-house gameplay.
  }
}

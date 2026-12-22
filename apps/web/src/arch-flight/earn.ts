// How a player earns the arch flight (design 80, AF1): by going to landmarks. What they have
// reached is the survey atlas that the sim keeps and `atlas-store` saves, so nothing new is stored.
import {
  type AtlasEntry,
  type AtlasSnapshot,
  deltaPosS,
  type Feature,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { featuresNear, type RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { type AtlasStore, createAtlasStore } from '../atlas-store/store.ts';
import { isFirstLightPosInOptionBWindow } from '../first-light/targets.ts';

/** Landmarks to reach, on any ring, before the flight is offered. */
export const LANDMARKS_TO_EARN = 3;
/** As far as a landmark is pointed out: about half an hour on foot. */
const POINT_OUT_M = 1_800;
/** Lower than this a landmark may be under water. */
const DRY_M = 1;

type SavedRings = Pick<AtlasStore, 'rings' | 'load' | 'dispose'>;

export interface LandmarkLog {
  /** False until the saved atlases have been read. */
  readonly ready: boolean;
  /** Landmarks reached, on every ring. */
  readonly reached: number;
  has(spec: RingSpec, feature: Pick<Feature, 'id' | 'nameSeed'>): boolean;
  stop(): void;
}

const keyOf = (ring: string, f: Pick<Feature, 'id' | 'nameSeed'>) =>
  `${ring}|${f.id}|${f.nameSeed}`;

/** Counts the landmarks the player has stood at, and calls `onReached` for each new one. */
export function watchLandmarks(
  app: Pick<App, 'sim'>,
  onReached: (entry: AtlasEntry) => void,
  openSaved: () => SavedRings = () => createAtlasStore({ eventTarget: null }),
): LandmarkLog {
  const reached = new Set<string>();
  const early = new Map<string, AtlasSnapshot>();
  let ready = false;
  let stopped = false;

  const add = (snapshot: AtlasSnapshot): AtlasEntry[] => {
    const fresh: AtlasEntry[] = [];
    for (const e of snapshot.entries) {
      const key = keyOf(snapshot.ringKey, { id: e.ref.id, nameSeed: e.nameSeed });
      if (e.how !== 'arrived' || reached.has(key)) continue;
      reached.add(key);
      fresh.push(e);
    }
    return fresh;
  };

  const readSaved = async (): Promise<void> => {
    const store = openSaved();
    try {
      for (const ring of await store.rings()) {
        if (stopped || reached.size >= LANDMARKS_TO_EARN) return;
        const saved = await store.load(ring.ringKey);
        if (saved) add(saved);
      }
    } catch {
      // A browser that keeps nothing still counts what is reached on this visit.
    } finally {
      store.dispose();
    }
  };

  const off = app.sim?.on('atlas', ({ snapshot }) => {
    if (ready) for (const e of add(snapshot)) onReached(e);
    else early.set(snapshot.ringKey, snapshot);
  });
  void readSaved().then(() => {
    if (stopped) return;
    for (const snapshot of early.values()) add(snapshot);
    early.clear();
    ready = true;
  });

  return {
    get ready() {
      return ready;
    },
    get reached() {
      return reached.size;
    },
    has: (spec, feature) => reached.has(keyOf(ringKey(spec), feature)),
    stop() {
      stopped = true;
      off?.();
    },
  };
}

export interface NextLandmark {
  readonly pos: RingPos;
  readonly distanceM: number;
}

/** The nearest landmark the player has not stood at yet, or null when none is in walking reach. */
export function nextLandmark(
  spec: RingSpec,
  ctx: RingContext,
  eye: RingPos,
  log: Pick<LandmarkLog, 'has'>,
): NextLandmark | null {
  let best: NextLandmark | null = null;
  for (const f of featuresNear(ctx, eye, POINT_OUT_M)) {
    const distanceM = Math.hypot(deltaPosS(eye, f.pos, spec.circumferenceM), f.pos.u - eye.u);
    if (distanceM <= f.sizeM || (best && distanceM >= best.distanceM)) continue;
    if (f.pos.h < DRY_M || isFirstLightPosInOptionBWindow(spec, f.pos) || log.has(spec, f))
      continue;
    best = { pos: f.pos, distanceM };
  }
  return best;
}

/** Which way to turn for a place: "ahead", "to your left", "to your right" or "behind you". */
export function bearingWords(spec: RingSpec, eye: RingPos, yaw: number, place: RingPos): string {
  const s = deltaPosS(eye, place, spec.circumferenceM);
  const u = place.u - eye.u;
  const turn = Math.atan2(
    -Math.sin(yaw) * s + Math.cos(yaw) * u,
    Math.cos(yaw) * s + Math.sin(yaw) * u,
  );
  if (Math.abs(turn) < Math.PI / 4) return 'ahead';
  if (Math.abs(turn) > (3 * Math.PI) / 4) return 'behind you';
  return turn > 0 ? 'to your right' : 'to your left';
}

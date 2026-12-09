// Live worker-pool ring class hot-swapper (#179): dynamically imports terrain ground evaluation
// only on the first class switch so initial boot bundle size stays unchanged.
import type { RingClass, RingSpec } from '@arcward/core';
import type { App } from '../app.ts';
import { buildRing, CLASS_ATMOSPHERE_FLAG } from '../world.ts';
import { buildHotSwapAddress, computeHotSwapTransform, projectRingSpawn } from './transform.ts';

export interface GroundSampler {
  heightAt(ts0: number, s: number, u: number): number;
}

export interface SwapController {
  swap(ringClass: RingClass, opts: { preserveView: boolean }): Promise<void>;
  stop(): void;
}

export interface CreateSwapControllerOptions {
  /** Optional injection for deterministic unit tests; defaults to lazy `@arcward/worldgen` import. */
  getGround?: (spec: RingSpec) => Promise<GroundSampler>;
}

const groundCache = new WeakMap<RingSpec, GroundSampler>();
const FLAT_GROUND: GroundSampler = { heightAt: () => 0 };
let worldgenModulePromise: Promise<typeof import('@arcward/worldgen')> | undefined;

async function defaultGetGround(spec: RingSpec): Promise<GroundSampler> {
  if (typeof spec.seed !== 'bigint' || typeof spec.ringClass !== 'string') return FLAT_GROUND;
  let cached = groundCache.get(spec);
  if (!cached) {
    if (!worldgenModulePromise) {
      const pending = import('@arcward/worldgen').catch((err) => {
        if (worldgenModulePromise === pending) worldgenModulePromise = undefined;
        throw err;
      });
      worldgenModulePromise = pending;
    }
    const { groundFor, ringContext } = await worldgenModulePromise;
    cached = groundFor(ringContext(spec));
    groundCache.set(spec, cached);
  }
  return cached;
}

/** Creates a serialized hot-swap controller bound to `app`. */
export function createSwapController(
  app: App,
  opts: CreateSwapControllerOptions = {},
): SwapController {
  const getGround = opts.getGround ?? defaultGetGround;
  let stopped = false;
  let queue: Promise<void> = Promise.resolve();

  const runSwap = async (ringClass: RingClass, preserveView: boolean): Promise<void> => {
    if (stopped) return;
    const oldSpec = app.spec;
    const currentView = app.readCurrentView?.();
    if (!oldSpec || !currentView || !app.updateRing) return;
    if (oldSpec.ringClass === ringClass) return;

    const currentAddress = app.address;
    const classAtmosphere = app.flags.includes(CLASS_ATMOSPHERE_FLAG);
    const { spec: newSpec, corrected } = buildRing(
      currentAddress.ring,
      { ...currentAddress.overrides, ringClass },
      classAtmosphere ? { classAtmosphere: true } : undefined,
    );

    const pos = currentView.pos;
    const targetSpawn = projectRingSpawn(oldSpec, newSpec, pos);

    let oldGroundH = 0;
    let newGroundH = 0;
    if (currentView.mode === 'fly' && preserveView) {
      const [oldGround, newGround] = await Promise.all([getGround(oldSpec), getGround(newSpec)]);
      if (stopped) return;
      // Clamp submerged seabed samples to sea level (0 m) so fly clearance stays above water.
      const clampToSeaLevel = (h: number): number => (Number.isFinite(h) ? Math.max(0, h) : 0);
      oldGroundH = clampToSeaLevel(oldGround.heightAt(pos.ts0, pos.s, pos.u));
      newGroundH = clampToSeaLevel(
        newGround.heightAt(targetSpawn.ts0, targetSpawn.s, targetSpawn.u),
      );
    }

    // Re-read the active spec in case boot/other updates ran; only proceed if unchanged from oldSpec.
    if (stopped || app.spec !== oldSpec) return;

    const transformed = computeHotSwapTransform({
      oldSpec,
      newSpec,
      pos,
      look: currentView.look,
      lastTimeS: currentView.timeS,
      mode: currentView.mode,
      oldGroundH,
      newGroundH,
    });

    const nextAddress = buildHotSwapAddress({
      spec: newSpec,
      correctedOverrides: corrected,
      currentAddress,
      spawn: transformed.spawn,
      look: transformed.look,
      timeS: transformed.timeS,
    });

    app.updateRing({
      spec: newSpec,
      address: nextAddress,
      spawn: transformed.spawn,
      look: transformed.look,
      timeS: transformed.timeS,
      ...(transformed.altM !== undefined ? { altM: transformed.altM } : {}),
      mode: currentView.mode,
      fromClass: oldSpec.ringClass,
      toClass: newSpec.ringClass,
      keepView: preserveView,
    });
  };

  return {
    swap(ringClass, swapOpts) {
      const next = queue.then(() => runSwap(ringClass, swapOpts.preserveView));
      // Keep future swaps runnable even if one swap rejects unexpectedly.
      queue = next.catch(() => {});
      return next;
    },
    stop() {
      stopped = true;
    },
  };
}

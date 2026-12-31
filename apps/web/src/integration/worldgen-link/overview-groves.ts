import type { OverviewData, RingKey, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { renderGroves } from '@arcward/render';
import type { GroveOverviewPatch, RingContext } from '@arcward/worldgen';
import type { OverviewPlantsTinter } from '../../overview-plants/tinter.ts';
import {
  applyArchGrovePatches,
  diffArchGrovePatches,
  indexArchGrovePatches,
} from '../../seed-carrying/arch-groves.ts';
import type { RenderWorldgen, WorldgenSource } from '../worldgen-lazy.ts';
import type { OverviewTaker, OverviewTexelPatch } from './types.ts';

interface OverviewUploadHost {
  getSpec(): RingSpec | null;
  getKey(): RingKey | null;
  getOverviewTakers(): readonly OverviewTaker[];
  getBands(): readonly OverviewData[];
  readonly wgSource: WorldgenSource;
  withWorldgen(fn: (wg: RenderWorldgen) => void): void;
  isOverviewPlantsEnabled(): boolean;
  getOverviewPlantsTinter(): OverviewPlantsTinter | null;
  ensureOverviewPlantsTinter(): void;
}

/** Handles overview band tinting, arch grove texel overlays, delta patches, and taker uploads. */
export function createOverviewUploader(host: OverviewUploadHost) {
  const tintedOverviewBands = new WeakMap<OverviewData, OverviewData>();
  // Planted groves on the arch (#5133, decision 2026-12-11-groves-mark-the-arch). Each band's
  // currently applied grove texels (including `before` RGB) are tracked so grove updates patch
  // only the changed/removed texels via `safePatchOverview` (#5202, #5279) instead of rebuilding
  // and re-uploading whole bands; falls back to full-band upload only when a taker declines.
  const grovePatchesByBand = new WeakMap<OverviewData, Map<number, GroveOverviewPatch>>();
  let groveCtx: RingContext | null = null;
  let groveCtxKey: RingKey | null = null;

  const archGroves = (band: OverviewData): OverviewData => {
    const spec = host.getSpec();
    const key = host.getKey();
    if (!spec || !key || band.ringKey !== key) return band;
    const plantings = renderGroves.plantings(key);
    if (plantings.length === 0) {
      grovePatchesByBand.delete(band);
      return band;
    }
    const wg = host.wgSource.now();
    if (!wg) {
      // Upload the plain band now; groves are patched in once worldgen lands (#6538).
      host.withWorldgen(syncGroves);
      return band;
    }
    try {
      if (groveCtxKey !== key || !groveCtx) {
        groveCtx = wg.ringContext(spec);
        groveCtxKey = key;
      }
      const patches = wg.groveOverviewPatches(groveCtx, band, plantings, renderGroves.timeS(key));
      const indexed = indexArchGrovePatches(band.width, patches);
      if (indexed) grovePatchesByBand.set(band, indexed);
      else grovePatchesByBand.delete(band);
      return applyArchGrovePatches(band, patches);
    } catch (e) {
      obs.error(e, { kind: 'worldgen.overview-groves' });
      return band;
    }
  };

  const uploadRaw = (band: OverviewData, takers = host.getOverviewTakers()): void => {
    for (const t of takers) {
      try {
        t.uploadOverview(band);
      } catch (e) {
        obs.error(e, { kind: 'worldgen.overview' });
      }
    }
  };

  const safePatchOverview = (patches: readonly OverviewTexelPatch[]): boolean => {
    const takers = host.getOverviewTakers();
    if (takers.length === 0) return false;
    for (let i = 0; i < takers.length; i++) {
      if (typeof takers[i]?.patchOverview !== 'function') return false;
    }
    let allOk = true;
    for (let i = 0; i < takers.length; i++) {
      const t = takers[i];
      if (!t?.patchOverview) return false;
      try {
        if (!t.patchOverview(patches)) allOk = false;
      } catch (e) {
        allOk = false;
        obs.error(e, { kind: 'worldgen.overview-patch' });
      }
    }
    return allOk;
  };

  const syncGroves = (): void => {
    const key = host.getKey();
    const spec = host.getSpec();
    const bands = host.getBands();
    if (!key || host.getOverviewTakers().length === 0 || !spec || bands.length === 0) return;
    const plantings = renderGroves.plantings(key);
    const timeS = renderGroves.timeS(key);
    const wg = host.wgSource.now();
    if (!wg) {
      host.withWorldgen(syncGroves);
      return;
    }
    try {
      if (plantings.length > 0 && (groveCtxKey !== key || !groveCtx)) {
        groveCtx = wg.ringContext(spec);
        groveCtxKey = key;
      }
      const deltaPatches: OverviewTexelPatch[] = [];
      const changedBands: {
        shown: OverviewData;
        nextPatches: readonly GroveOverviewPatch[];
        nextMap: Map<number, GroveOverviewPatch> | null;
      }[] = [];
      const overviewPlantsEnabled = host.isOverviewPlantsEnabled();
      for (const b of bands) {
        const shown = (overviewPlantsEnabled && tintedOverviewBands.get(b)) || b;
        if (shown.ringKey !== key) continue;
        const prev = grovePatchesByBand.get(shown);
        const nextPatches =
          plantings.length > 0 && groveCtx
            ? wg.groveOverviewPatches(groveCtx, shown, plantings, timeS)
            : [];
        const { delta, nextMap } = diffArchGrovePatches(shown.width, prev, nextPatches);
        if (delta.length === 0) continue;
        for (let i = 0; i < delta.length; i++) {
          const p = delta[i];
          if (p) deltaPatches.push(p);
        }
        changedBands.push({ shown, nextPatches, nextMap });
      }
      if (deltaPatches.length === 0) return;
      if (safePatchOverview(deltaPatches)) {
        for (const entry of changedBands) {
          if (entry.nextMap) grovePatchesByBand.set(entry.shown, entry.nextMap);
          else grovePatchesByBand.delete(entry.shown);
        }
        return;
      }
      for (const entry of changedBands) {
        if (entry.nextMap) grovePatchesByBand.set(entry.shown, entry.nextMap);
        else grovePatchesByBand.delete(entry.shown);
        uploadRaw(applyArchGrovePatches(entry.shown, entry.nextPatches));
      }
    } catch (e) {
      obs.error(e, { kind: 'worldgen.overview-groves' });
    }
  };
  renderGroves.subscribe((change) => {
    if (change.ringKey === host.getKey()) syncGroves();
  });

  const uploadOverviewBand = (
    baseBand: OverviewData,
    dirtyRows?: readonly [number, number],
    takers = host.getOverviewTakers(),
  ): void => {
    const safeUploadOverview = (band: OverviewData): void => uploadRaw(archGroves(band), takers);
    const spec = host.getSpec();
    if (!host.isOverviewPlantsEnabled() || !spec) {
      safeUploadOverview(baseBand);
      return;
    }
    try {
      host.ensureOverviewPlantsTinter();
      const tinter = host.getOverviewPlantsTinter();
      if (!tinter) {
        safeUploadOverview(baseBand);
        return;
      }
      const existing = tintedOverviewBands.get(baseBand);
      const { band: tinted } = tinter.tintBand(spec, baseBand, existing, dirtyRows);
      if (tinted !== baseBand) {
        tintedOverviewBands.set(baseBand, tinted);
      }
      safeUploadOverview(tinted);
    } catch (e) {
      obs.error(e, { kind: 'worldgen.overview-plants' });
      safeUploadOverview(baseBand);
    }
  };

  return {
    onRingChanged(): void {
      groveCtx = null;
      groveCtxKey = null;
    },
    dropTintedBand(band: OverviewData): void {
      tintedOverviewBands.delete(band);
    },
    uploadOverviewBand,
    safePatchOverview,
    reuploadPlainBands(): void {
      if (host.getOverviewTakers().length === 0) return;
      for (const b of host.getBands()) uploadRaw(archGroves(b));
    },
    reuploadTintedBands(takers = host.getOverviewTakers()): void {
      if (takers.length === 0 || !host.getSpec()) return;
      for (const b of host.getBands()) uploadOverviewBand(b, undefined, takers);
    },
  };
}

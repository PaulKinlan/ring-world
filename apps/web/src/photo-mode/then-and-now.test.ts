// Comprehensive Node tests for Photo Mode "Then and Now" viewpoints & wipe comparator (#5984).
import type { MainToSim } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import type { WorkerFrameCaptureHandle } from '../postcard/worker-capture.ts';
import { attachPhotoMode } from './boot.ts';
import { PHOTO_COMPARE_CSS } from './compare-ui.ts';
import { PHOTO_MODE_FLAG } from './state.ts';
import {
  computeAspectAlignmentCrops,
  computeCaptureFovForAspectMatch,
  computePoseAlignmentDrift,
  projectAlignedLandmarkUv,
  runThenAndNowComparison,
} from './then-and-now.ts';
import {
  canonicalViewpointRingKey,
  checkViewpointCompatibility,
  deleteViewpointRecord,
  loadViewpointsForRing,
  PHOTO_VIEWPOINTS_STORAGE_PREFIX,
  saveViewpointRecord,
  viewpointsStorageKey,
} from './viewpoints-store.ts';

const PNG_1X1_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SAMPLE_DATA_URL_A = `data:image/png;base64,${PNG_1X1_B64}`;
const SAMPLE_DATA_URL_B =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    key(i: number) {
      return [...map.keys()][i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
}

function makeFakeDom() {
  const createdByTag = new Map<string, ReturnType<typeof makeNode>[]>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const makeNode = (tag: string) => {
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const attrs = new Map<string, string>();
    const node = {
      tag,
      id: '',
      className: '',
      src: '',
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      children: [] as unknown[],
      hidden: false,
      disabled: false,
      value: '',
      type: '',
      textContent: '',
      listeners,
      classList: {
        set: new Set<string>(),
        add(c: string) {
          this.set.add(c);
        },
        remove(c: string) {
          this.set.delete(c);
        },
        contains(c: string) {
          return this.set.has(c);
        },
        toggle(c: string, force?: boolean) {
          if (force === undefined) {
            if (this.set.has(c)) this.set.delete(c);
            else this.set.add(c);
            return this.set.has(c);
          }
          if (force) this.set.add(c);
          else this.set.delete(c);
          return force;
        },
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      removeAttribute(k: string) {
        attrs.delete(k);
      },
      addEventListener(t: string, fn: (ev: unknown) => void) {
        let set = listeners.get(t);
        if (!set) {
          set = new Set();
          listeners.set(t, set);
        }
        set.add(fn);
      },
      removeEventListener(t: string, fn: (ev: unknown) => void) {
        listeners.get(t)?.delete(fn);
      },
      dispatch(t: string, extra: Record<string, unknown> = {}) {
        let prevented = false;
        const ev = {
          type: t,
          target: node,
          get defaultPrevented() {
            return prevented;
          },
          preventDefault() {
            prevented = true;
          },
          stopPropagation() {},
          ...extra,
        };
        for (const fn of listeners.get(t) ?? []) {
          fn(ev);
        }
        return prevented;
      },
      append(...children: unknown[]) {
        for (const c of children) this.children.push(c);
      },
      appendChild(c: unknown) {
        this.children.push(c);
        return c;
      },
      replaceChildren(...children: unknown[]) {
        this.children = children;
      },
      getBoundingClientRect() {
        return { left: 100, top: 50, width: 800, height: 450, right: 900, bottom: 500 };
      },
      click() {
        this.dispatch('click');
      },
      remove() {},
    };
    return node;
  };

  const head = makeNode('head');
  const body = makeNode('body');
  const docElement = makeNode('html');
  const doc = {
    documentElement: docElement,
    head,
    body,
    activeElement: null,
    createElement(tag: string) {
      const node = makeNode(tag);
      let list = createdByTag.get(tag);
      if (!list) {
        list = [];
        createdByTag.set(tag, list);
      }
      list.push(node);
      return node;
    },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    location: { origin: 'https://arcward.app', pathname: '/amber-hollow', search: '' },
    addEventListener(t: string, fn: (ev: unknown) => void) {
      let set = winListeners.get(t);
      if (!set) {
        set = new Set();
        winListeners.set(t, set);
      }
      set.add(fn);
    },
    removeEventListener(t: string, fn: (ev: unknown) => void) {
      winListeners.get(t)?.delete(fn);
    },
  };
  return { doc, win, createdByTag, winListeners };
}

describe('photo-mode Then and Now viewpoints & alignment (#5984)', () => {
  it('aligns fixed 3D landmarks across landscape <-> portrait changes with sub-pixel precision', () => {
    const landmark1 = { yaw: 0.18, pitch: -0.09 };
    const landmark2 = { yaw: -0.24, pitch: 0.14 };

    // Case 1: Saved in landscape (1280x720, FOV 80), recaptured in portrait (450x800).
    const savedFov = 80;
    const captureFov1 = computeCaptureFovForAspectMatch(savedFov, 1280 / 720, 450 / 800);
    const plan1 = computeAspectAlignmentCrops(1280, 720, savedFov, 450, 800, captureFov1);

    for (const lm of [landmark1, landmark2]) {
      const uvA = projectAlignedLandmarkUv(lm.yaw, lm.pitch, 1280, 720, savedFov, plan1.savedCrop);
      const uvB = projectAlignedLandmarkUv(
        lm.yaw,
        lm.pitch,
        450,
        800,
        captureFov1,
        plan1.currentCrop,
      );
      expect(Math.abs(uvA.u - uvB.u) * plan1.stageWidth).toBeLessThan(0.01);
      expect(Math.abs(uvA.v - uvB.v) * plan1.stageHeight).toBeLessThan(0.01);
    }

    // Case 2: Saved in portrait (450x800, FOV 80), recaptured in landscape (1440x900).
    const captureFov2 = computeCaptureFovForAspectMatch(savedFov, 450 / 800, 1440 / 900);
    expect(captureFov2).toBe(savedFov);
    const plan2 = computeAspectAlignmentCrops(450, 800, savedFov, 1440, 900, captureFov2);
    for (const lm of [landmark1, landmark2]) {
      const uvA = projectAlignedLandmarkUv(lm.yaw, lm.pitch, 450, 800, savedFov, plan2.savedCrop);
      const uvB = projectAlignedLandmarkUv(
        lm.yaw,
        lm.pitch,
        1440,
        900,
        captureFov2,
        plan2.currentCrop,
      );
      expect(Math.abs(uvA.u - uvB.u) * plan2.stageWidth).toBeLessThan(0.01);
      expect(Math.abs(uvA.v - uvB.v) * plan2.stageHeight).toBeLessThan(0.01);
    }

    const zeroDrift = computePoseAlignmentDrift(
      { ts0: 2, s: 120.1234, u: 14.5678, h: 42.125 },
      [1.12345, -0.23456],
      { ts0: 2, s: 120.1234, u: 14.5678, h: 42.125 },
      [1.12345, -0.23456],
      100_000,
      80,
      720,
    );
    expect(zeroDrift.posDriftM).toBe(0);
    expect(zeroDrift.projectedPxDrift).toBe(0);
    expect(zeroDrift.inaccessible).toBe(false);
  });

  it('saves viewpoints cleanly, keeps comparator inert when unused, supports touch/arrow/toggle/Escape & reload persistence, and leaks zero releases or listeners', async () => {
    expect(PHOTO_COMPARE_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(PHOTO_COMPARE_CSS).toContain('@media (forced-colors: active)');
    expect(PHOTO_COMPARE_CSS).toContain('@media (max-width: 600px), (pointer: coarse)');
    expect(PHOTO_COMPARE_CSS).toContain('.aw-tan-handle.aw-tan-handle');
    expect(PHOTO_COMPARE_CSS).toContain('.aw-tan-btn.aw-tan-btn');
    expect(PHOTO_COMPARE_CSS).toContain('min-height: 44px;');
    expect(PHOTO_COMPARE_CSS).not.toContain('!important');

    const { spec: specA } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    const { spec: specB } = ringSpecFromName('dawn-arch', { ringClass: 'small' });
    const storage = makeMemoryStorage();
    const { doc, win, createdByTag, winListeners } = makeFakeDom();

    let currentSpec = specA;
    let camPos = { ts0: 3, s: 214.625, u: -18.375, h: 54.25 };
    let camLook: [number, number] = [1.4567, -0.1825];
    let camMode: 'walk' | 'fly' = 'fly';
    let camFovDeg = 76;
    let timeS = 300;
    const simSent: MainToSim[] = [];
    const ringListeners: Array<(u: unknown) => void> = [];

    const app = {
      get spec() {
        return currentSpec;
      },
      address: { ring: specA.name, overrides: {}, flags: [PHOTO_MODE_FLAG] },
      flags: [PHOTO_MODE_FLAG],
      get fovDeg() {
        return camFovDeg;
      },
      setFov(next: number) {
        camFovDeg = next;
      },
      readCurrentView: () => ({ pos: camPos, look: camLook, timeS, mode: camMode }),
      readLiveView: () => ({ tick: 1, pos: camPos, look: camLook }),
      onRingChange: (fn: (u: unknown) => void) => {
        ringListeners.push(fn);
        return () => undefined;
      },
      sim: {
        send(msg: MainToSim) {
          simSent.push(msg);
          if (msg.type === 'teleport') {
            camPos = { ...msg.pos };
            camLook = [msg.look[0], msg.look[1]];
          } else if (msg.type === 'setMode') {
            camMode = msg.mode;
          } else if (msg.type === 'setTime') {
            timeS = msg.timeS;
          }
        },
        on: () => () => undefined,
      },
    } as unknown as App;

    let captureCount = 0;
    let releaseCount = 0;
    let nowMs = 1_000_000;
    let currentFrameLabel = 'then-bare-valley';
    const captureHandle: WorkerFrameCaptureHandle = {
      async requestRaw() {
        throw new Error('unused');
      },
      async provider() {
        captureCount += 1;
        nowMs += 15;
        return {
          source: { tag: currentFrameLabel } as unknown as CanvasImageSource,
          width: 1280,
          height: 720,
          via: 'provider',
          release() {
            releaseCount += 1;
          },
        };
      },
      dispose() {},
    };

    const encodeFrame = (src: CanvasImageSource) => {
      const tag = (src as unknown as { tag?: string }).tag ?? 'frame';
      return tag === 'then-bare-valley' ? SAMPLE_DATA_URL_A : SAMPLE_DATA_URL_B;
    };

    const ctrl = attachPhotoMode(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      storage,
      capture: captureHandle,
      composePostcard: async () => ({
        blob: new Blob(['png'], { type: 'image/png' }),
        width: 1280,
        height: 720,
      }),
      encodeFrame,
      settleComparison: async () => undefined,
      now: () => nowMs,
      genVersion: '1-dev',
    });

    // Zero capture work when unused.
    expect(captureCount).toBe(0);
    expect(ctrl.comparing).toBe(false);

    // 1. Deliberate Save this viewpoint (measures storedBytes & captureLatency).
    const saveRes = await ctrl.saveViewpoint?.('Bare Valley Before Grove');
    expect(saveRes?.ok).toBe(true);
    expect(saveRes?.storedBytes).toBeGreaterThan(100);
    expect(captureCount).toBe(1);
    expect(releaseCount).toBe(1);
    expect(ctrl.viewpoints?.length).toBe(1);
    const saved = ctrl.viewpoints?.[0];
    if (!saved) throw new Error('expected saved viewpoint');
    expect(saved.imageDataUrl).toBe(SAMPLE_DATA_URL_A);
    expect(saved.fovDeg).toBe(76);

    // Confirm ordinary postcard export stays intact.
    const exported = await ctrl.exportPostcard();
    expect(exported).toBe(true);
    expect(captureCount).toBe(2);
    expect(releaseCount).toBe(2);

    // 2. Move elsewhere, change FOV/mode, advance current ring time, and reload controller.
    ctrl.stop();
    camPos = { ts0: 12, s: 55, u: 120, h: 12 };
    camLook = [0.2, 0.3];
    camMode = 'walk';
    camFovDeg = 92;
    timeS = 7200; // Later ring time!
    currentFrameLabel = 'now-tall-grove';
    simSent.length = 0;

    const reloaded = attachPhotoMode(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      storage,
      capture: captureHandle,
      encodeFrame,
      settleComparison: async () => undefined,
      now: () => nowMs,
      genVersion: '1', // Launching gen '1' stays compatible with '1-dev'.
    });
    expect(reloaded.viewpoints?.length).toBe(1);

    // 3. Compare at current ring time -> never sends setTime, preserves original image, aligns Now.
    const cmp = await reloaded.compareViewpoint?.(saved.id);
    expect(cmp?.status).toBe('compared');
    expect(cmp?.beforeUrl).toBe(SAMPLE_DATA_URL_A);
    expect(cmp?.afterUrl).toBe(SAMPLE_DATA_URL_B);
    expect(cmp?.captureLatencyMs).toBeGreaterThanOrEqual(0);
    expect(simSent.some((m) => m.type === 'setTime')).toBe(false);
    expect(timeS).toBe(7200); // Never rewound save/ring time!
    expect(reloaded.comparing).toBe(true);
    // Camera temporarily moved to saved exact pose & FOV:
    expect(camPos).toEqual(saved.pos);
    expect(camLook).toEqual([...saved.look]);
    expect(camFovDeg).toBe(76);
    // Original disk image stayed untouched:
    expect(loadViewpointsForRing(storage, saved.ringKey).viewpoints[0]?.imageDataUrl).toBe(
      SAMPLE_DATA_URL_A,
    );

    // 4. Touch / pointer drag + arrow keys + toggle on wipe divider.
    const stage = createdByTag
      .get('div')
      ?.find((d) => d.getAttribute('data-photo-compare-stage') === '1');
    const divider = createdByTag
      .get('div')
      ?.find((d) => d.getAttribute('data-compare-divider') === '1');
    const thenImg = createdByTag
      .get('img')
      ?.find((i) => i.getAttribute('data-compare-layer') === 'then');
    const toggleBtn = createdByTag
      .get('button')
      ?.find((b) => b.getAttribute('data-compare-toggle') === '1');
    expect(stage && divider && thenImg && toggleBtn).toBeTruthy();

    stage?.dispatch('pointerdown', { clientX: 700, pointerId: 1 }); // (700 - 100) / 800 = 75%
    expect(divider?.getAttribute('aria-valuenow')).toBe('75');
    expect(thenImg?.style.clipPath).toBe('inset(0 25% 0 0)');

    divider?.dispatch('keydown', { code: 'ArrowLeft', shiftKey: false });
    expect(divider?.getAttribute('aria-valuenow')).toBe('70');
    divider?.dispatch('keydown', { code: 'ArrowRight', shiftKey: true });
    expect(divider?.getAttribute('aria-valuenow')).toBe('71');
    toggleBtn?.dispatch('click');
    expect(divider?.getAttribute('aria-valuenow')).toBe('0');
    toggleBtn?.dispatch('click');
    expect(divider?.getAttribute('aria-valuenow')).toBe('100');

    // Touch drag fallback
    stage?.dispatch('touchstart', { touches: [{ clientX: 300 }] }); // (300 - 100) / 800 = 25%
    expect(divider?.getAttribute('aria-valuenow')).toBe('25');

    // 5. Escape closes comparator cleanly, clears image URLs, and restores prior camera + FOV + mode!
    const keydowns = [...(winListeners.get('keydown') ?? [])];
    for (const fn of keydowns) {
      fn({
        code: 'Escape',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        preventDefault() {},
      });
    }
    expect(reloaded.comparing).toBe(false);
    expect(thenImg?.src).toBe('');
    expect(camPos).toEqual({ ts0: 12, s: 55, u: 120, h: 12 });
    expect(camLook).toEqual([0.2, 0.3]);
    expect(camMode).toBe('walk');
    expect(camFovDeg).toBe(92);

    // 6. Repeated open/close leak check: every capture released cleanly and listeners cleaned up on stop.
    for (let i = 0; i < 4; i += 1) {
      await reloaded.compareViewpoint?.(saved.id);
      reloaded.closeComparison?.();
    }
    expect(releaseCount).toBe(captureCount);
    expect(thenImg?.src).toBe('');

    // Ring switch never leaks saved viewpoints across different rings.
    currentSpec = specB;
    for (const fn of ringListeners)
      fn({ spec: specB, spawn: { ts0: 0, s: 0, u: 0, h: 2 }, timeS: 0 });
    expect(reloaded.viewpoints?.length).toBe(0);

    // Switch back and test Delete Viewpoint cleanly removing empty storage key.
    currentSpec = specA;
    for (const fn of ringListeners)
      fn({ spec: specA, spawn: { ts0: 0, s: 0, u: 0, h: 2 }, timeS: 0 });
    expect(reloaded.viewpoints?.length).toBe(1);
    expect(reloaded.deleteViewpoint?.(saved.id)).toBe(true);
    expect(reloaded.viewpoints?.length).toBe(0);
    expect(storage.getItem(viewpointsStorageKey(saved.ringKey))).toBeNull();

    reloaded.stop();
    expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
  });

  it('handles missing images, legacy v0 metadata, incompatible generators, different rings, inaccessible terrain displacement, failed recapture, and full storage safely (#5984)', async () => {
    const { spec: specA } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    const { spec: specB } = ringSpecFromName('dawn-arch', { ringClass: 'small' });
    const ringKeyA = canonicalViewpointRingKey(specA);
    const storage = makeMemoryStorage();

    // 1. Old v0 metadata + missing image record + bogus XSS image URL:
    storage.setItem(
      `${PHOTO_VIEWPOINTS_STORAGE_PREFIX}${ringKeyA}`,
      JSON.stringify({
        v: 0,
        viewpoints: [
          {
            id: 'legacy-1',
            label: 'Old View\u0007',
            s: 10,
            u: 2,
            h: 5,
            yaw: 0.5,
            pitch: 0.1,
            image: SAMPLE_DATA_URL_A,
          },
          {
            id: 'missing-img',
            label: 'Corrupt Photo',
            s: 12,
            u: 0,
            h: 4,
            image: 'javascript:alert(1)',
          },
        ],
      }),
    );

    const loaded = loadViewpointsForRing(storage, ringKeyA);
    expect(loaded.legacyMigratedCount).toBe(2);
    const legacyOk = loaded.viewpoints.find((v) => v.id === 'legacy-1');
    const missingImg = loaded.viewpoints.find((v) => v.id === 'missing-img');
    expect(legacyOk?.metadataStatus).toBe('migrated-legacy');
    expect(legacyOk?.imageMissing).toBe(false);
    expect(missingImg?.imageMissing).toBe(true);
    expect(missingImg?.imageDataUrl).toBe('');
    if (!legacyOk || !missingImg) throw new Error('expected migrated records');

    // Missing image check -> refuses comparison overlay cleanly.
    expect(checkViewpointCompatibility(missingImg, specA, '1').reason).toBe('missing-image');
    // Different ring -> never compares two different rings.
    expect(checkViewpointCompatibility(legacyOk, specB, '1').reason).toBe('different-ring');
    // Incompatible generator -> refuses overlay cleanly while offering original.
    expect(
      checkViewpointCompatibility(legacyOk, { ...specA, generator: 'volcanic-caldera-v1' }, '1')
        .reason,
    ).toBe('incompatible-generator');
    expect(checkViewpointCompatibility(legacyOk, specA, '2').reason).toBe('incompatible-generator');

    // 2. Full storage (`QuotaExceededError`): keeps existing records intact.
    const quotaStorage: Storage = {
      length: 1,
      clear: () => undefined,
      getItem: (k) => storage.getItem(k),
      key: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new DOMException('QuotaExceeded', 'QuotaExceededError');
      },
    };
    const fullSave = saveViewpointRecord(quotaStorage, ringKeyA, {
      ...legacyOk,
      id: 'new-vp-quota',
    });
    expect(fullSave.ok).toBe(false);
    expect(fullSave.reason).toBe('storage-full');
    expect(loadViewpointsForRing(storage, ringKeyA).viewpoints.length).toBe(2);

    // 3. Inaccessible spot (sim lifted body +4.5 m to avoid terrain clipping) -> fallback with original image.
    const restoredHistory: Array<{ pos: { h: number }; mode: string }> = [];
    let releasedFailed = 0;
    const inaccessibleRes = await runThenAndNowComparison({
      saved: legacyOk,
      currentSpec: specA,
      currentGenVersion: '1',
      priorCamera: { pos: { ts0: 0, s: 50, u: 0, h: 3 }, look: [0, 0], mode: 'walk', fovDeg: 80 },
      applyRestore: (p) => restoredHistory.push({ pos: p.pos, mode: p.mode }),
      readSettledPose: () => ({ pos: { ts0: 0, s: 10, u: 2, h: 9.5 }, look: [0.5, 0.1] }),
      capture: {
        requestRaw: async () => {
          throw new Error('unused');
        },
        provider: async () => {
          throw new Error('should not capture inaccessible');
        },
        dispose: () => undefined,
      },
    });
    expect(inaccessibleRes.status).toBe('fallback');
    expect(inaccessibleRes.reason).toBe('inaccessible');
    expect(inaccessibleRes.beforeUrl).toBe(SAMPLE_DATA_URL_A);
    expect(restoredHistory[restoredHistory.length - 1]?.pos.h).toBe(3);

    // 4. Failed recapture -> preserves saved photo & restores prior camera cleanly.
    const failedCaptureRes = await runThenAndNowComparison({
      saved: legacyOk,
      currentSpec: specA,
      currentGenVersion: '1',
      priorCamera: { pos: { ts0: 0, s: 88, u: 1, h: 7 }, look: [0, 0], mode: 'walk', fovDeg: 82 },
      applyRestore: (p) => restoredHistory.push({ pos: p.pos, mode: p.mode }),
      readSettledPose: () => ({ pos: legacyOk.pos, look: legacyOk.look }),
      capture: {
        requestRaw: async () => {
          throw new Error('unused');
        },
        provider: async () => ({
          source: {} as CanvasImageSource,
          width: 100,
          height: 100,
          via: 'provider',
          release: () => {
            releasedFailed += 1;
          },
        }),
        dispose: () => undefined,
      },
      encodeFrame: () => {
        throw new Error('canvas OOM');
      },
    });
    expect(failedCaptureRes.status).toBe('fallback');
    expect(failedCaptureRes.reason).toBe('capture-failed');
    expect(failedCaptureRes.beforeUrl).toBe(SAMPLE_DATA_URL_A);
    expect(releasedFailed).toBe(1);
    expect(restoredHistory[restoredHistory.length - 1]?.pos.h).toBe(7);

    // 5. Deletion cleanly deletes single record while keeping siblings.
    const del = deleteViewpointRecord(storage, ringKeyA, 'missing-img');
    expect(del.deleted).toBe(true);
    expect(del.remaining.map((v) => v.id)).toEqual(['legacy-1']);
  });
});

import { PROTOCOL_VERSION } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../../app.ts';
import { addressPath } from '../../base-path.ts';
import { type CapturedFrame, captureCanvasFrame } from '../../postcard/capture.ts';
import { addressFromView, timeForT } from '../../world.ts';
import {
  getPhotoStudioContextBadges,
  prunePhotoStudioContextTags,
  resolveOptionBStripBadge,
} from '../context-stamps.ts';
import {
  buildPostcardStamp,
  composeStudioPostcardCanvas,
  computeLetterboxCrop,
  formatShotMetadataCard,
  PHOTO_STUDIO_ASPECTS,
  PHOTO_STUDIO_EVENT,
  PHOTO_STUDIO_GUIDES,
  PHOTO_STUDIO_LIGHTING_PRESETS,
  type PhotoStudioAspect,
  type PhotoStudioGuide,
  type PhotoStudioLightingId,
  type PhotoStudioState,
  type PostcardStampMeta,
  resolvePhotoStudioOrigin,
} from '../model.ts';
import { copyViaHiddenTextarea } from './dom.ts';
import { setSvgVisibility, triggerCanvasPngDownload } from './guides.ts';
import {
  type AttachPhotoStudioOptions,
  COPY_FEEDBACK_MS,
  type PhotoStudioBootState,
  type PhotoStudioExportResult,
  safeCall,
} from './types.ts';

interface PhotoStudioActionsContext {
  readonly app: App;
  readonly safeOpts: AttachPhotoStudioOptions;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly sharedWorld: boolean;
  readonly getNowMs: () => number;
  readonly state: PhotoStudioBootState;
}

export interface PhotoStudioActions {
  emitState(): void;
  syncStageLayout(): void;
  getContextBadges(): readonly string[];
  getPostcardStamp(): PostcardStampMeta;
  syncContextBarDom(): void;
  syncDom(): void;
  setOpen(next: boolean): void;
  setGuide(guide: PhotoStudioGuide): void;
  setAspect(aspect: PhotoStudioAspect): void;
  setLighting(presetId: PhotoStudioLightingId): boolean;
  setStampEnabled(enabled: boolean): void;
  capturePostcard(): Promise<PhotoStudioExportResult | null>;
  getShotCardText(): string;
  copyShotCard(): Promise<string | null>;
}

export function createPhotoStudioActions(actx: PhotoStudioActionsContext): PhotoStudioActions {
  const { app, safeOpts, doc, win, sharedWorld, getNowMs, state } = actx;

  const emitState = (): void => {
    if (!doc || typeof doc.dispatchEvent !== 'function') return;
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(PHOTO_STUDIO_EVENT, { detail: state.studioState }));
      } else {
        doc.dispatchEvent({
          type: PHOTO_STUDIO_EVENT,
          detail: state.studioState,
        } as unknown as Event);
      }
    } catch {
      // Isolate event listener throws.
    }
  };

  const syncStageLayout = (): void => {
    const dom = state.dom;
    if (!dom) return;
    const s = state.studioState;
    const showStage =
      !state.stopped && !state.capturing && s.open && (s.guide !== 'off' || s.aspect !== 'full');
    dom.stage.hidden = !showStage;
    if (!showStage) return;

    const vw = typeof win?.innerWidth === 'number' && win.innerWidth > 0 ? win.innerWidth : 1280;
    const vh = typeof win?.innerHeight === 'number' && win.innerHeight > 0 ? win.innerHeight : 720;
    const crop = computeLetterboxCrop(vw, vh, s.aspect);

    if (dom.barTop.style) dom.barTop.style.height = `${crop.barTopPx}px`;
    if (dom.barBottom.style) dom.barBottom.style.height = `${crop.barBottomPx}px`;
    if (dom.barLeft.style) dom.barLeft.style.width = `${crop.barLeftPx}px`;
    if (dom.barRight.style) dom.barRight.style.width = `${crop.barRightPx}px`;
    if (dom.guideFrame.style) {
      dom.guideFrame.style.top = `${crop.sy}px`;
      dom.guideFrame.style.left = `${crop.sx}px`;
      dom.guideFrame.style.width = `${crop.sw}px`;
      dom.guideFrame.style.height = `${crop.sh}px`;
    }

    setSvgVisibility(dom.thirdsSvg, s.guide === 'thirds');
    setSvgVisibility(dom.spiralSvg, s.guide === 'golden-spiral');
    setSvgVisibility(dom.crosshairSvg, s.guide === 'horizon-crosshair');
  };

  const getContextBadges = (): readonly string[] => {
    state.contextTags = prunePhotoStudioContextTags(state.contextTags, getNowMs());
    return getPhotoStudioContextBadges(state.contextTags);
  };

  const getPostcardStamp = (): PostcardStampMeta => {
    const s = state.studioState;
    const activePreset = s.lighting
      ? PHOTO_STUDIO_LIGHTING_PRESETS.find((p) => p.id === s.lighting)
      : undefined;
    return buildPostcardStamp(app, s.aspect, activePreset?.dayFraction, getContextBadges());
  };

  const syncContextBarDom = (): void => {
    const dom = state.dom;
    if (!dom) return;
    state.contextTags = prunePhotoStudioContextTags(state.contextTags, getNowMs());
    let livePos: { ts0: number; s: number; u: number; h: number } | undefined;
    try {
      livePos = app?.readLiveView?.()?.pos ?? app?.readCurrentView?.()?.pos;
    } catch {
      livePos = undefined;
    }
    const stripBadge = resolveOptionBStripBadge(app?.spec, livePos);
    if (stripBadge) {
      dom.stripBadgeEl.setAttribute('data-ps-strip-badge', stripBadge.kind);
      dom.stripBadgeEl.textContent = stripBadge.label;
      dom.stripBadgeEl.hidden = false;
    } else {
      dom.stripBadgeEl.removeAttribute('data-ps-strip-badge');
      dom.stripBadgeEl.textContent = '';
      dom.stripBadgeEl.hidden = true;
    }

    const byKind = new Map(state.contextTags.map((t) => [t.kind, t.badge]));
    const syncChip = (el: HTMLElement, text: string | undefined): void => {
      if (text) {
        el.textContent = text;
        el.hidden = false;
      } else {
        el.textContent = '';
        el.hidden = true;
      }
    };
    syncChip(dom.shelterChipEl, byKind.get('shelter'));
    syncChip(dom.faunaChipEl, byKind.get('fauna'));
    syncChip(dom.flightChipEl, byKind.get('flight'));

    dom.contextBarEl.hidden = !stripBadge && state.contextTags.length === 0;
  };

  const syncDom = (): void => {
    const dom = state.dom;
    const s = state.studioState;
    if (dom) {
      dom.panel.hidden = !s.open;
      dom.trigger.setAttribute('aria-expanded', s.open ? 'true' : 'false');
      syncContextBarDom();
      const liveStamp = getPostcardStamp();
      dom.stampPreviewEl.textContent = `${liveStamp.captionLine} · Hdg ${liveStamp.bearingLabel}`;
      for (const [id, btn] of dom.guideBtns) {
        btn.setAttribute('aria-pressed', id === s.guide ? 'true' : 'false');
      }
      for (const [id, btn] of dom.aspectBtns) {
        btn.setAttribute('aria-pressed', id === s.aspect ? 'true' : 'false');
      }
      for (const [id, btn] of dom.lightingBtns) {
        btn.setAttribute('aria-pressed', id === s.lighting ? 'true' : 'false');
      }
      dom.stampBtn.setAttribute('aria-checked', s.stampEnabled ? 'true' : 'false');
      dom.stampBadge.textContent = s.stampEnabled ? 'ON' : 'OFF';
      dom.statusEl.textContent = s.status;
      syncStageLayout();
    }
    emitState();
  };

  const update = (patch: Partial<PhotoStudioState>): void => {
    if (state.stopped) return;
    state.studioState = { ...state.studioState, ...patch };
    syncDom();
  };

  const setOpen = (next: boolean): void => {
    if (state.stopped) return;
    update({ open: Boolean(next) });
  };

  const setGuide = (guide: PhotoStudioGuide): void => {
    if (state.stopped) return;
    const label = PHOTO_STUDIO_GUIDES.find((g) => g.id === guide)?.label ?? guide;
    update({ guide, status: `Composition guide: ${label}.` });
  };

  const setAspect = (aspect: PhotoStudioAspect): void => {
    if (state.stopped) return;
    const label = PHOTO_STUDIO_ASPECTS.find((a) => a.id === aspect)?.label ?? aspect;
    update({ aspect, status: `Frame aspect: ${label}.` });
  };

  const setLighting = (presetId: PhotoStudioLightingId): boolean => {
    if (state.stopped) return false;
    if (sharedWorld) {
      update({ status: 'Shared /w/ world — solo lighting presets locked.' });
      return false;
    }
    const preset = PHOTO_STUDIO_LIGHTING_PRESETS.find((p) => p.id === presetId);
    if (!preset) return false;
    if (app?.spec && app?.sim && typeof app.sim.send === 'function') {
      try {
        const live = app.readLiveView?.() ?? app.readCurrentView?.();
        const pos = live?.pos ?? { ts0: 0, s: 0, u: 0, h: 2 };
        const timeS = timeForT(app.spec, pos, preset.dayFraction, app.flags);
        if (Number.isFinite(timeS)) {
          app.sim.send({ v: PROTOCOL_VERSION, type: 'setTime', timeS });
        }
      } catch {
        // Isolate sim worker errors cleanly.
      }
    }
    update({ lighting: preset.id, status: `Lighting set to ${preset.label}.` });
    safeCall(() => obs.event('photo-studio.lighting', { preset: preset.id }));
    return true;
  };

  const setStampEnabled = (enabled: boolean): void => {
    if (state.stopped) return;
    const next = Boolean(enabled);
    update({
      stampEnabled: next,
      status: next ? 'Clean Postcard Stamp enabled.' : 'Clean Postcard Stamp hidden.',
    });
  };

  const capturePostcard = async (): Promise<PhotoStudioExportResult | null> => {
    if (state.stopped || state.capturing || !doc) return null;
    state.capturing = true;
    update({ status: 'Capturing clean postcard PNG…' });
    let frame: CapturedFrame | null = null;
    try {
      if (typeof safeOpts.captureFrame === 'function') {
        frame = await safeOpts.captureFrame();
      } else if (state.workerCapture) {
        frame = await state.workerCapture.provider({ scale: 1 });
      } else {
        const canvasEl =
          typeof doc.querySelector === 'function'
            ? (doc.querySelector('canvas') as HTMLCanvasElement | null)
            : null;
        if (canvasEl) {
          frame = await captureCanvasFrame(canvasEl);
        }
      }
      if (!frame || state.stopped) {
        update({ status: 'No active canvas frame available to capture.' });
        return null;
      }
      const stamp = getPostcardStamp();
      const s = state.studioState;
      const outCanvas = composeStudioPostcardCanvas({
        doc,
        source: frame.source,
        sourceWidth: frame.width,
        sourceHeight: frame.height,
        aspect: s.aspect,
        stampEnabled: s.stampEnabled,
        stamp,
      });
      const result: PhotoStudioExportResult = {
        canvas: outCanvas,
        filename: stamp.filename,
        stamp,
        width: outCanvas.width,
        height: outCanvas.height,
      };
      if (typeof safeOpts.onExport === 'function') {
        safeOpts.onExport(result);
      } else {
        triggerCanvasPngDownload(doc, outCanvas, result.filename);
      }
      update({
        status: `Saved ${result.filename} (${result.width}×${result.height}${s.stampEnabled ? ' · stamped' : ''}).`,
      });
      safeCall(() =>
        obs.event('photo-studio.export', {
          aspect: s.aspect,
          stamped: s.stampEnabled,
          width: result.width,
          height: result.height,
        }),
      );
      return result;
    } catch {
      update({ status: 'Postcard capture unavailable on this surface.' });
      return null;
    } finally {
      safeCall(() => frame?.release());
      state.capturing = false;
      syncStageLayout();
    }
  };

  const buildShotDeepLink = (): string => {
    const origin = resolvePhotoStudioOrigin(win?.location?.origin);
    if (app?.spec && app?.address) {
      try {
        const live = app.readLiveView?.();
        const cur = app.readCurrentView?.();
        const pos = live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
        const rawLook = live?.look ?? cur?.look;
        const look: [number, number] =
          Array.isArray(rawLook) && rawLook.length >= 2 ? [rawLook[0], rawLook[1]] : [0, 0];
        const timeS = typeof cur?.timeS === 'number' && Number.isFinite(cur.timeS) ? cur.timeS : 0;
        const addr = addressFromView(app.spec, app.address, { pos, look, timeS }, app.flags);
        return `${origin}${addressPath(addr)}`;
      } catch {
        // Fall through to current window location.
      }
    }
    const rawPath = typeof win?.location?.pathname === 'string' ? win.location.pathname : '/';
    const path = rawPath.startsWith('/') && !rawPath.startsWith('//') ? rawPath : '/';
    const search = typeof win?.location?.search === 'string' ? win.location.search : '';
    return `${origin}${path}${search}`;
  };

  const writeClipboardText = async (text: string): Promise<void> => {
    if (typeof safeOpts.copyText === 'function') {
      await safeOpts.copyText(text);
      return;
    }
    if (typeof navigator?.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return;
    }
    if (
      doc?.body &&
      typeof doc.createElement === 'function' &&
      typeof doc.execCommand === 'function'
    ) {
      copyViaHiddenTextarea(doc, text);
      return;
    }
    throw new Error('clipboard unavailable');
  };

  const getShotCardText = (): string => {
    const stamp = getPostcardStamp();
    return formatShotMetadataCard({
      stamp,
      aspect: state.studioState.aspect,
      lighting: state.studioState.lighting,
      deepLinkUrl: buildShotDeepLink(),
    });
  };

  const copyShotCard = async (): Promise<string | null> => {
    if (state.stopped) return null;
    const card = getShotCardText();
    try {
      await writeClipboardText(card);
      if (state.stopped) return null;
      update({ status: 'Copied shot metadata & shareable link to clipboard.' });
      if (state.dom) {
        state.dom.copyShotBtn.textContent = 'Copied Shot Card!';
        if (state.copyResetTimer !== null) {
          const prevTimer = state.copyResetTimer;
          state.copyResetTimer = null;
          safeCall(() => clearTimeout(prevTimer));
        }
        if (typeof setTimeout === 'function') {
          state.copyResetTimer = setTimeout(() => {
            state.copyResetTimer = null;
            if (!state.stopped && state.dom) {
              state.dom.copyShotBtn.textContent = 'Copy Shot Metadata & Link';
            }
          }, COPY_FEEDBACK_MS);
        }
      }
      safeCall(() =>
        obs.event('photo-studio.copy_shot_card', {
          aspect: state.studioState.aspect,
          lighting: state.studioState.lighting ?? 'live',
        }),
      );
      return card;
    } catch {
      if (!state.stopped) update({ status: 'Could not copy shot metadata to clipboard.' });
      return null;
    }
  };

  return {
    emitState,
    syncStageLayout,
    getContextBadges,
    getPostcardStamp,
    syncContextBarDom,
    syncDom,
    setOpen,
    setGuide,
    setAspect,
    setLighting,
    setStampEnabled,
    capturePostcard,
    getShotCardText,
    copyShotCard,
  };
}

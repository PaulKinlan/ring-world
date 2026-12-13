// Runtime controller connecting the Ring of the Day shared atlas, overhead arch layer,
// atlas strip, gallery modal, and postcard offer button (`web-day-gallery`, #4923).
// Loaded lazily under `?flags=ring-of-the-day` (0 B cold-boot impact when the flag is off).
import { dayOf, ringOfTheDay } from '@arcward/address';
import { sectorKey } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { DEFAULT_FOV_RAD } from '@arcward/sim';
import type { App } from '../app.ts';
import { POSTCARD_CAPTURED_EVENT } from '../postcard/overlay.ts';
import { resolvePostcardCaptureDay } from '../ring-of-the-day/postcards.ts';
import { markedDay } from '../ring-of-the-day/route.ts';
import { sectorOf } from '../world.ts';
import {
  type DayAtlasDocument,
  fetchDayAtlas,
  offerDayPostcard,
  submitDaySurvey,
} from './client.ts';
import {
  createFoundAtlasStrip,
  type FoundArchViewSample,
  mountFoundArchLayer,
} from './found-layer.ts';
import { type DayGalleryModalHandle, openDayGallery } from './gallery.ts';
import { createPostcardOfferBar, type PendingPostcardOffer } from './offer.ts';
import { acquireDayGalleryStyle } from './style.ts';

const DEFAULT_POLL_MS = 60_000;

export interface AttachDayGalleryOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly now?: () => number;
  /** Live polling interval in ms (0 disables background polling, e.g. in tests). Default 60 s. */
  readonly pollMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly hostCanvas?: HTMLCanvasElement | null;
  readonly locale?: string;
}

export interface DayGalleryController {
  /** Fetches the active day's shared atlas and updates the arch & atlas layers. */
  refresh(): Promise<DayAtlasDocument | null>;
  /** Opens the gallery modal for `date` (defaults to active daily ring or UTC today). */
  openGallery(date?: string): Promise<DayGalleryModalHandle | undefined>;
  stop(): void;
}

export function attachDayGallery(
  app: App,
  options: AttachDayGalleryOptions = {},
): DayGalleryController {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const now = options.now ?? Date.now;
  const fetchFn = options.fetchFn;
  const releaseStyle = acquireDayGalleryStyle(doc);

  let stopped = false;
  let activeAtlas: DayAtlasDocument | null = null;
  let activeDate: string | undefined;
  let pendingPostcard: PendingPostcardOffer | null = null;
  let modal: DayGalleryModalHandle | undefined;
  let pollTimer: ReturnType<Window['setInterval']> | undefined;
  let domObserver: MutationObserver | undefined;
  let galleryCardBtn: HTMLButtonElement | undefined;
  const sentSurveys = new Set<string>();

  const currentRing = (): string => (typeof app.address?.ring === 'string' ? app.address.ring : '');
  const currentRingKey = (): string | undefined => {
    try {
      return app.spec ? ringKey(app.spec) : undefined;
    } catch {
      return undefined;
    }
  };

  const resolveActiveDay = (): { date: string; isToday: boolean } | null => {
    const ring = currentRing();
    if (!ring) return null;
    const today = dayOf(now());
    if (ring === ringOfTheDay(today).ring) {
      return { date: today, isToday: true };
    }
    const marked = markedDay(win.location.hash, ring);
    if (marked) {
      return { date: marked, isToday: marked === today };
    }
    return null;
  };

  const currentSectorId = (): string | null => {
    try {
      const spec = app.spec;
      if (!spec) return null;
      const view = app.readCurrentView?.() ?? app.readLiveView?.();
      if (!view?.pos) return null;
      const sec = sectorOf(spec, view.pos);
      return sectorKey(sec.i, sec.j);
    } catch {
      return null;
    }
  };

  const readArchView = (): FoundArchViewSample | null => {
    try {
      const live = app.readLiveView?.() ?? app.readCurrentView?.();
      if (!live?.pos || !live.look) return null;
      const fovRad =
        typeof app.fovDeg === 'number' && Number.isFinite(app.fovDeg)
          ? (app.fovDeg * Math.PI) / 180
          : DEFAULT_FOV_RAD;
      return {
        pos: live.pos,
        yaw: live.look[0],
        pitch: live.look[1],
        fovRad,
      };
    } catch {
      return null;
    }
  };

  const hostCanvas =
    options.hostCanvas !== undefined
      ? options.hostCanvas
      : ((doc.getElementById('game') ?? doc.querySelector('canvas')) as HTMLCanvasElement | null);

  const archLayer = hostCanvas
    ? mountFoundArchLayer({ hostCanvas, readView: readArchView, doc, win })
    : null;

  const openGallery = async (
    requestedDate?: string,
  ): Promise<DayGalleryModalHandle | undefined> => {
    if (stopped) return undefined;
    modal?.close();
    try {
      app.exitPointerLock?.();
    } catch {
      // Ignore if pointer is not locked.
    }
    const today = dayOf(now());
    const active = resolveActiveDay();
    const targetDate = requestedDate ?? active?.date ?? today;

    let docForModal: DayAtlasDocument | null;
    if (activeAtlas && activeAtlas.date === targetDate) {
      docForModal = activeAtlas;
    } else {
      const fetched = await fetchDayAtlas(targetDate, fetchFn ? { fetchFn } : {});
      if (stopped) return undefined;
      docForModal = fetched.ok ? fetched.document : null;
    }

    const isWalkingThisRing = active?.date === targetDate;
    modal = openDayGallery({
      doc,
      date: targetDate,
      today,
      atlas: docForModal,
      isWalkingThisRing,
      search: win.location.search,
      ...(options.locale ? { locale: options.locale } : {}),
      hasPendingPostcard: pendingPostcard?.date === targetDate,
      onOfferPending:
        pendingPostcard && pendingPostcard.date === targetDate
          ? async () => {
              if (!pendingPostcard) return false;
              const res = await offerDayPostcard(pendingPostcard.date, pendingPostcard.blob, {
                sectorId: pendingPostcard.sectorId,
                ...(fetchFn ? { fetchFn } : {}),
              });
              if (res.ok && !stopped) {
                pendingPostcard = null;
                offerBar.hide();
                const updated = await refresh();
                modal?.update(updated);
                return true;
              }
              return false;
            }
          : undefined,
      onClose: () => {
        modal = undefined;
      },
    });
    return modal;
  };

  const atlasStrip = createFoundAtlasStrip(doc, {
    onOpenGallery: () => {
      void openGallery();
    },
  });

  const offerBar = createPostcardOfferBar({
    doc,
    onOffer: async (pending) => {
      const result = await offerDayPostcard(pending.date, pending.blob, {
        sectorId: pending.sectorId,
        ...(fetchFn ? { fetchFn } : {}),
      });
      if (result.ok && !stopped) {
        pendingPostcard = null;
        await refresh();
      }
      return result;
    },
    onOpenGallery: (date) => {
      void openGallery(date);
    },
  });

  const mountDomAttachments = (): void => {
    if (stopped) return;
    if (atlasStrip.element.isConnected && galleryCardBtn?.isConnected) return;
    // Attach the "Found so far" strip inside the Atlas panel sheet when mounted.
    if (!atlasStrip.element.isConnected) {
      const atlasSheet = doc.querySelector<HTMLElement>('.aw-p-atlas .aw-atlas-sheet');
      if (atlasSheet) {
        atlasSheet.prepend(atlasStrip.element);
      }
    }
    // Add a compact "Gallery" button beside "Past days" on the Today's Ring card when mounted.
    if (!galleryCardBtn?.isConnected) {
      const rotdActions = doc.querySelector<HTMLElement>('.aw-rotd .aw-rotd-actions');
      if (rotdActions) {
        galleryCardBtn = doc.createElement('button');
        galleryCardBtn.type = 'button';
        galleryCardBtn.className = 'aw-rotd-btn aw-dg-card-gallery-btn';
        galleryCardBtn.textContent = 'Gallery';
        galleryCardBtn.addEventListener('click', () => {
          void openGallery();
        });
        rotdActions.append(galleryCardBtn);
      }
    }
  };

  const syncLayers = (): void => {
    const active = resolveActiveDay();
    const atlasForLayers = active && activeAtlas?.date === active.date ? activeAtlas : null;
    archLayer?.update(app.spec, atlasForLayers);
    atlasStrip.update(app.spec, atlasForLayers);
  };

  const refresh = async (): Promise<DayAtlasDocument | null> => {
    if (stopped) return null;
    mountDomAttachments();
    const active = resolveActiveDay();
    if (!active) {
      activeDate = undefined;
      activeAtlas = null;
      syncLayers();
      return null;
    }
    activeDate = active.date;
    const fetched = await fetchDayAtlas(active.date, fetchFn ? { fetchFn } : {});
    if (stopped) return null;
    // Guard against ring switches while fetch was in flight.
    if (resolveActiveDay()?.date !== active.date) return null;
    activeAtlas = fetched.ok ? fetched.document : null;
    syncLayers();
    if (modal && modal.element.dataset.date === active.date) {
      modal.update(activeAtlas);
    }
    return activeAtlas;
  };

  // Report player discoveries to today's live shared atlas (strictly sectorId + featureId, no free text).
  const offAtlas = app.sim?.on?.('atlas', (msg) => {
    if (stopped) return;
    const active = resolveActiveDay();
    if (!active?.isToday) return;
    const snap = msg?.snapshot;
    if (!snap || snap.ringKey !== currentRingKey() || !Array.isArray(snap.entries)) return;
    let submittedAny = false;
    for (const entry of snap.entries) {
      if (!entry?.ref) continue;
      const sKey = sectorKey(entry.ref.i, entry.ref.j);
      const fid = entry.ref.id;
      const dedup = `${active.date}:${sKey}:${fid}`;
      if (sentSurveys.has(dedup)) continue;
      sentSurveys.add(dedup);
      submittedAny = true;
      void submitDaySurvey(active.date, sKey, fid, fetchFn ? { fetchFn } : {}).then((ok) => {
        if (ok && !stopped) void refresh();
      });
    }
    if (!submittedAny && Array.isArray(snap.visitedSectors)) {
      for (const sKey of snap.visitedSectors) {
        const dedup = `${active.date}:${sKey}:0`;
        if (sentSurveys.has(dedup)) continue;
        sentSurveys.add(dedup);
        void submitDaySurvey(active.date, sKey, null, fetchFn ? { fetchFn } : {});
      }
    }
  });

  const onPostcardCaptured = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<unknown>).detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const { blob, width, height, url } = detail as {
      blob?: unknown;
      width?: unknown;
      height?: unknown;
      url?: unknown;
    };
    if (
      !blob ||
      typeof (blob as { arrayBuffer?: unknown }).arrayBuffer !== 'function' ||
      typeof width !== 'number' ||
      typeof height !== 'number' ||
      typeof url !== 'string'
    ) {
      return;
    }
    const today = dayOf(now());
    const captureDate = resolvePostcardCaptureDay({
      nowMs: now(),
      hash: win.location.hash,
      ringName: currentRing(),
      captureUrl: url,
    });
    // Offer button appears ONLY for today's live unfrozen ring.
    if (captureDate !== today) return;
    pendingPostcard = {
      date: today,
      blob: blob as Blob,
      width,
      height,
      sectorId: currentSectorId(),
    };
    offerBar.show(pendingPostcard);
  };
  win.addEventListener(POSTCARD_CAPTURED_EVENT, onPostcardCaptured);

  const onHashOrRing = (): void => {
    offerBar.hide();
    pendingPostcard = null;
    void refresh();
  };
  const offRing = app.onRingChange?.(() => {
    win.setTimeout(onHashOrRing, 0);
  });
  win.addEventListener('hashchange', onHashOrRing);

  mountDomAttachments();
  if (typeof MutationObserver !== 'undefined') {
    domObserver = new MutationObserver(() => mountDomAttachments());
    domObserver.observe(doc.body, { childList: true, subtree: true });
  }

  void refresh();
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  if (pollMs > 0) {
    pollTimer = win.setInterval(() => {
      if (stopped || doc.visibilityState === 'hidden') return;
      const active = resolveActiveDay();
      if (active?.isToday && active.date === activeDate) {
        void refresh();
      }
    }, pollMs);
  }

  return {
    refresh,
    openGallery,
    stop() {
      if (stopped) return;
      stopped = true;
      if (pollTimer !== undefined) win.clearInterval(pollTimer);
      pollTimer = undefined;
      domObserver?.disconnect();
      domObserver = undefined;
      win.removeEventListener(POSTCARD_CAPTURED_EVENT, onPostcardCaptured);
      win.removeEventListener('hashchange', onHashOrRing);
      offAtlas?.();
      offRing?.();
      modal?.close();
      modal = undefined;
      offerBar.dispose();
      archLayer?.dispose();
      atlasStrip.dispose();
      galleryCardBtn?.remove();
      galleryCardBtn = undefined;
      releaseStyle();
    },
  };
}

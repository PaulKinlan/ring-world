// Lazy-loaded Cinematic Photo Studio & Postcard Capture controller (`?flags=photo-studio`, v4).
// `#5106`-clean: zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`.
import type { App } from '../app.ts';
import { attachPhotoStudioClipCapture } from '../chrome-caps/ui-triggers.ts';
import type { ClipCaptureCanvasLike } from '../clip-capture/types.ts';
import { createWorkerFrameCapture } from '../postcard/worker-capture.ts';
import { createPhotoStudioActions } from './boot/actions.ts';
import { mountStudioDom, PHOTO_STUDIO_CSS } from './boot/dom.ts';
import { attachPhotoStudioListeners } from './boot/events.ts';
import {
  type AttachPhotoStudioOptions,
  isPhotoStudioCleanViewActive,
  type PhotoStudioBootState,
  type PhotoStudioController,
  type PhotoStudioExportResult,
  safeCall,
} from './boot/types.ts';
import { isSharedWorldPath, PHOTO_STUDIO_HOTKEY } from './model.ts';

export {
  type AttachPhotoStudioOptions,
  PHOTO_STUDIO_CSS,
  type PhotoStudioController,
  type PhotoStudioExportResult,
};

const INITIAL_STAMP_PREVIEW = 'Open Ringworld · Ring Continents · 0 m AGL · Hdg 000° N';

/** Attaches the Cinematic Photo Studio & Postcard Capture dock cleanly to `app`. */
export function attachPhotoStudio(
  app: App,
  opts: AttachPhotoStudioOptions = {},
): PhotoStudioController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const sharedWorld = isSharedWorldPath(win?.location?.pathname);
  const getNowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();

  const workerCapture =
    !safeOpts.captureFrame &&
    app?.render &&
    typeof app.render.on === 'function' &&
    typeof app.render.send === 'function'
      ? createWorkerFrameCapture(app.render)
      : null;

  const state: PhotoStudioBootState = {
    stopped: false,
    capturing: false,
    copyResetTimer: null,
    contextTags: [],
    seenContextEvents: new WeakSet<Event>(),
    studioState: {
      open: false,
      guide: 'off',
      aspect: 'full',
      lighting: null,
      stampEnabled: false,
      sharedWorld,
      status: `Ready · Press ${PHOTO_STUDIO_HOTKEY} to toggle studio.`,
    },
    dom: null,
    workerCapture,
    clipCaptureHandle: null,
  };

  const actions = createPhotoStudioActions({
    app,
    safeOpts,
    doc,
    win,
    sharedWorld,
    getNowMs,
    state,
  });

  if (doc) {
    state.dom = mountStudioDom(doc, sharedWorld, INITIAL_STAMP_PREVIEW, {
      onToggleOpen: () => actions.setOpen(!state.studioState.open),
      onClose: () => {
        actions.setOpen(false);
        if (!isPhotoStudioCleanViewActive(doc)) {
          safeCall(() => state.dom?.trigger.focus?.());
        }
      },
      onGuide: (g) => actions.setGuide(g),
      onAspect: (a) => actions.setAspect(a),
      onLighting: (l) => {
        actions.setLighting(l);
      },
      onToggleStamp: () => actions.setStampEnabled(!state.studioState.stampEnabled),
      onCopyShotCard: () => {
        void actions.copyShotCard();
      },
      onCapture: () => {
        void actions.capturePostcard();
      },
    });
    if (state.dom) {
      state.clipCaptureHandle = attachPhotoStudioClipCapture({
        doc,
        win,
        actionsHost: state.dom.actionsEl,
        getCanvas: () =>
          (typeof doc.querySelector === 'function'
            ? doc.querySelector('canvas')
            : null) as ClipCaptureCanvasLike | null,
        getRingSlug: () => app?.address?.ring || app?.spec?.name || 'arcward',
        onStatus: (msg) => {
          if (state.dom && !state.stopped) state.dom.statusEl.textContent = msg;
        },
      });
    }
  }

  const stop = attachPhotoStudioListeners({
    app,
    doc,
    win,
    sharedWorld,
    getNowMs,
    state,
    actions,
  });

  return {
    get state() {
      return state.studioState;
    },
    setOpen: actions.setOpen,
    setGuide: actions.setGuide,
    setAspect: actions.setAspect,
    setLighting: actions.setLighting,
    setStampEnabled: actions.setStampEnabled,
    getContextBadges: actions.getContextBadges,
    getPostcardStamp: actions.getPostcardStamp,
    getShotCardText: actions.getShotCardText,
    capturePostcard: actions.capturePostcard,
    copyShotCard: actions.copyShotCard,
    stop,
  };
}

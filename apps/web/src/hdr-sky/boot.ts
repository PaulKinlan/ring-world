// ?flags=hdr-sky (#4894, docs/design/42-hdr-sky.md): on an HDR screen, at Medium quality
// and above, ask the render worker for the extended canvas and the highlight gain. The
// player can turn it off or change its strength in Options. Photos and postcards are read
// back by the renderer as the standard picture whatever this asks for.
import {
  type MainToRender,
  PROTOCOL_VERSION,
  QUALITY_PRESET_ALLOWS_HDR,
  resolveQualityPreset,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { watchDynamicRange } from './detect.ts';
import { type HdrSkyRow, mountHdrSkyRow } from './options-row.ts';
import {
  type HdrRequest,
  type HdrSkySettings,
  hdrRequestFor,
  loadHdrSkySettings,
  normalizeHdrSkySettings,
  saveHdrSkySettings,
} from './settings.ts';

/** 1 when the session is on a screen that can show HDR, 0 when not. */
export const HDR_CAPABLE_METRIC = 'web.hdr.capable';

export interface HdrSkyHandle {
  readonly settings: HdrSkySettings;
  readonly screenIsHdr: boolean;
  /** What was last sent to the render worker. */
  readonly request: HdrRequest;
  set(next: Partial<HdrSkySettings>): void;
  /**
   * For anything that records the canvas itself (`captureStream`): the picture is standard
   * until the returned function is called.
   */
  holdStandard(): () => void;
  stop(): void;
}

export interface AttachHdrSkyOptions {
  readonly win?: Pick<Window, 'matchMedia'> | null;
  readonly doc?: Document | null;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

type HdrApp = Pick<App, 'quality' | 'qualityPreset' | 'render' | 'onQualityChange'>;

const handles = new WeakMap<object, HdrSkyHandle>();

/** The running HDR sky of this app, if the flag is on. */
export function hdrSkyOf(app: object): HdrSkyHandle | undefined {
  return handles.get(app);
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function attachHdrSky(app: HdrApp, opts: AttachHdrSkyOptions = {}): HdrSkyHandle {
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  const doc =
    opts.doc === undefined ? (typeof document === 'undefined' ? null : document) : opts.doc;
  let settings = loadHdrSkySettings(storage);
  let screenIsHdr = false;
  let holds = 0;
  let stopped = false;
  let reported = false;
  let request: HdrRequest = hdrRequestFor({ settings, screenIsHdr, quality: app.quality });
  let row: HdrSkyRow | undefined;

  const send = (): void => {
    if (stopped) return;
    request = hdrRequestFor({
      settings,
      screenIsHdr,
      quality: app.quality,
      ...(app.qualityPreset !== undefined ? { preset: app.qualityPreset } : {}),
      held: holds > 0,
    });
    const msg: MainToRender = {
      v: PROTOCOL_VERSION,
      type: 'setQuality',
      quality: app.quality,
      ...(app.qualityPreset !== undefined ? { preset: app.qualityPreset } : {}),
      outputRange: request.outputRange,
      hdrHeadroom: request.hdrHeadroom,
    };
    app.render?.send(msg);
    row?.update(rowState());
  };

  const rowState = () => ({
    settings,
    screenIsHdr,
    active: request.outputRange === 'extended',
    qualityAllows: QUALITY_PRESET_ALLOWS_HDR[resolveQualityPreset(app.quality, app.qualityPreset)],
  });

  const set = (next: Partial<HdrSkySettings>): void => {
    if (stopped) return;
    settings = normalizeHdrSkySettings({ ...settings, ...next });
    saveHdrSkySettings(storage, settings);
    send();
  };

  if (doc) row = mountHdrSkyRow(doc, rowState(), set);

  const stopWatching = watchDynamicRange((isHdr) => {
    screenIsHdr = isHdr;
    if (!reported) {
      reported = true;
      obs.gauge(HDR_CAPABLE_METRIC, isHdr ? 1 : 0);
    }
    send();
  }, opts.win);

  // The page's own quality message does not carry the range, so say it again after each.
  const stopQuality = app.onQualityChange(() => send());

  const handle: HdrSkyHandle = {
    get settings() {
      return settings;
    },
    get screenIsHdr() {
      return screenIsHdr;
    },
    get request() {
      return request;
    },
    set,
    holdStandard() {
      let released = false;
      holds++;
      send();
      return () => {
        if (released) return;
        released = true;
        holds--;
        send();
      };
    },
    stop() {
      if (stopped) return;
      // Back to the standard picture before going quiet.
      holds++;
      send();
      stopped = true;
      stopWatching();
      stopQuality();
      row?.stop();
      row = undefined;
      handles.delete(app);
    },
  };
  handles.set(app, handle);
  return handle;
}

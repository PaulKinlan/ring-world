// Lazy-loaded bare-`/` Share actions (loaded strictly on click via `./api.ts`):
//   1. `captureAndShareScreenshot`: captures a crisp PNG from the live WebGPU render worker
//      (`createWorkerFrameCapture` + `composePostcardBlob`, with `<canvas>.toBlob` fallback) and
//      invokes `navigator.share({ files: [pngFile], title, text, url })` when supported, falling
//      back cleanly to `navigator.share({ title, text, url })` + PNG download + clipboard copy.
//   2. `activateAndShareLiveLocation`: generates a live multiplayer `/w/<ring>/...` join URL at
//      exact current `(sector, x, y, t, look)`, updates the URL in place, lazily activates `/w/`
//      shared-world & live-presence sync so friends spawn right beside you, and invokes Web Share
//      + clipboard copy (with clean fallback when clipboard refuses).
import { formatAddress } from '@arcward/address';
import type { WorldAddress } from '@arcward/core';
import type { ShareLiveLocationResult, ShareScreenshotResult } from '@arcward/ui';
import type { App } from '../app.ts';
import {
  composePostcardBlob,
  formatPostcardCaption,
  postcardFilename,
} from '../postcard/compose.ts';
import { createWorkerFrameCapture } from '../postcard/worker-capture.ts';
import { addressFromView } from '../world.ts';

export const LIVE_SHARE_FLAGS = ['live-presence', 'shared-edits'] as const;
export const MAX_SHARE_FLAGS = 128;
export const MAX_SHARE_FLAG_CHARS = 64;
export const MAX_SHARE_LABEL_CHARS = 96;
export const DEFAULT_NATIVE_SHARE_TIMEOUT_MS = 12_000;

const VALID_SHARE_FLAG_RE = /^[a-z0-9-]+$/;

function stripShareControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    out += raw[i] ?? '';
  }
  return out;
}

function sanitizeShareLabel(raw: unknown, fallback = 'arcward'): string {
  if (typeof raw !== 'string') return fallback;
  const clean = stripShareControlChars(raw).trim().slice(0, MAX_SHARE_LABEL_CHARS);
  return clean.length > 0 ? clean : fallback;
}

export interface ShareNavigatorLike {
  readonly webdriver?: boolean;
  share?(data: ShareData): Promise<void>;
  canShare?(data?: ShareData): boolean;
  clipboard?: {
    writeText(text: string): Promise<void>;
  };
}

export interface ShareActionDeps {
  readonly origin?: string;
  readonly navigator?: ShareNavigatorLike;
  readonly doc?: Pick<Document, 'createElement' | 'body'>;
  readonly history?: Pick<History, 'replaceState'>;
  readonly downloadBlob?: (blob: Blob, filename: string) => void;
  readonly shareTimeoutMs?: number;
  readonly capturePngBlob?: (
    app: App,
    address: WorldAddress,
    origin: string,
  ) => Promise<{ blob: Blob; filename: string }>;
  readonly activateLiveSync?: (app: App, livePath: string) => Promise<() => void>;
}

export interface LiveLocationState {
  readonly alreadyActivated: boolean;
  onActivated(cleanup: () => void): void;
}

function isAbortError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError',
  );
}

type NativeShareAttempt = 'shared' | 'aborted' | 'unavailable';

async function invokeNativeWebShare(
  nav: ShareNavigatorLike | undefined,
  data: ShareData,
  timeoutMs?: number,
): Promise<NativeShareAttempt> {
  // Automated/headless WebDriver sessions (notably macOS Chromium's NSSharingServicePicker)
  // can leave `navigator.share()` pending forever with no window to dismiss; skip straight
  // to PNG download + clipboard copy, and bound interactive calls against stalled OS pickers.
  if (!nav || typeof nav.share !== 'function' || nav.webdriver === true) {
    return 'unavailable';
  }
  const safeTimeoutMs =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : DEFAULT_NATIVE_SHARE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const sharePromise = Promise.resolve(nav.share(data));
    // Suppress late rejections if the share sheet settles after the timeout fallback ran.
    void sharePromise.catch(() => {});
    const timedOut = await Promise.race([
      sharePromise.then(() => false as const),
      new Promise<true>((resolve) => {
        timer = setTimeout(() => resolve(true), safeTimeoutMs);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    return timedOut ? 'unavailable' : 'shared';
  } catch (err) {
    return isAbortError(err) ? 'aborted' : 'unavailable';
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function parseSafeHttpOrigin(candidate: unknown): string | null {
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed === 'null') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function resolveOrigin(explicit?: string): string {
  const safeExplicit = parseSafeHttpOrigin(explicit);
  if (safeExplicit) return safeExplicit;
  try {
    if (typeof location !== 'undefined') {
      const safeLoc = parseSafeHttpOrigin(location.origin);
      if (safeLoc) return safeLoc;
    }
  } catch {
    // Ignore non-browser location access.
  }
  return 'https://arcward.app';
}

function isFiniteLiveView(view: unknown): view is {
  pos: { ts0: number; s: number; u: number; h: number };
  look: readonly [number, number];
  timeS: number;
} {
  if (!view || typeof view !== 'object' || Array.isArray(view)) return false;
  if (
    !Object.hasOwn(view, 'pos') ||
    !Object.hasOwn(view, 'look') ||
    !Object.hasOwn(view, 'timeS')
  ) {
    return false;
  }
  const v = view as { pos?: unknown; look?: unknown; timeS?: unknown };
  if (!v.pos || typeof v.pos !== 'object' || Array.isArray(v.pos)) return false;
  if (
    !Object.hasOwn(v.pos, 'ts0') ||
    !Object.hasOwn(v.pos, 's') ||
    !Object.hasOwn(v.pos, 'u') ||
    !Object.hasOwn(v.pos, 'h')
  ) {
    return false;
  }
  const p = v.pos as Record<string, unknown>;
  return (
    typeof p.ts0 === 'number' &&
    Number.isFinite(p.ts0) &&
    typeof p.s === 'number' &&
    Number.isFinite(p.s) &&
    typeof p.u === 'number' &&
    Number.isFinite(p.u) &&
    typeof p.h === 'number' &&
    Number.isFinite(p.h) &&
    Array.isArray(v.look) &&
    v.look.length >= 2 &&
    typeof v.look[0] === 'number' &&
    Number.isFinite(v.look[0]) &&
    typeof v.look[1] === 'number' &&
    Number.isFinite(v.look[1]) &&
    typeof v.timeS === 'number' &&
    Number.isFinite(v.timeS)
  );
}

function resolveLiveAddress(
  app: Pick<App, 'spec' | 'address' | 'readCurrentView'>,
  fallback: WorldAddress,
): WorldAddress {
  const base = fallback ?? app.address;
  if (app.spec && typeof app.readCurrentView === 'function') {
    try {
      const view = app.readCurrentView();
      if (isFiniteLiveView(view)) {
        return addressFromView(app.spec, base, {
          pos: view.pos,
          look: [view.look[0], view.look[1]],
          timeS: view.timeS,
        });
      }
    } catch {
      // Fall back to provided address.
    }
  }
  return base;
}

/** Builds a canonical `/w/<ring>/...` path & URL preserving exact current sector, coords, look, and time. */
export function buildLiveLocationLink(
  origin: string,
  address: WorldAddress,
): { readonly path: string; readonly url: string; readonly liveAddress: WorldAddress } {
  const safeAddr: WorldAddress =
    address && typeof address === 'object' && !Array.isArray(address)
      ? address
      : { ring: 'amber-hollow', overrides: {}, flags: [] };
  const rawFlags =
    Object.hasOwn(safeAddr, 'flags') && Array.isArray(safeAddr.flags) ? safeAddr.flags : [];
  const merged = new Set<string>();
  const maxExisting = Math.max(0, MAX_SHARE_FLAGS - LIVE_SHARE_FLAGS.length);
  for (let i = 0; i < rawFlags.length && merged.size < maxExisting; i++) {
    const item = rawFlags[i];
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (
      clean.length > 0 &&
      clean.length <= MAX_SHARE_FLAG_CHARS &&
      VALID_SHARE_FLAG_RE.test(clean)
    ) {
      merged.add(clean);
    }
  }
  for (const liveFlag of LIVE_SHARE_FLAGS) {
    merged.add(liveFlag);
  }
  const mergedFlags = Array.from(merged);
  const liveAddress: WorldAddress = {
    ...safeAddr,
    shared: true,
    flags: mergedFlags,
  };
  const rawPath = formatAddress(liveAddress);
  const path = rawPath.startsWith('/') && !rawPath.startsWith('//') ? rawPath : '/';
  const url = new URL(path, resolveOrigin(origin)).href;
  return { path, url, liveAddress };
}

function defaultDownloadBlob(
  blob: Blob,
  filename: string,
  doc: Pick<Document, 'createElement' | 'body'> | undefined,
): void {
  if (!doc || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
  const href = URL.createObjectURL(blob);
  const link = doc.createElement('a') as HTMLAnchorElement;
  link.href = href;
  link.download = sanitizeShareLabel(filename, 'arcward-screenshot.png');
  link.rel = 'noopener';
  link.style.display = 'none';
  try {
    doc.body?.appendChild(link);
    link.click();
  } finally {
    try {
      link.remove();
    } catch {
      // Ignore detached DOM errors.
    }
    const timer = setTimeout(() => {
      try {
        if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(href);
      } catch {
        // Ignore revokeObjectURL errors in stub environments.
      }
    }, 1000);
    (timer as { unref?: () => void }).unref?.();
  }
}

async function defaultCapturePngBlob(
  app: App,
  address: WorldAddress,
  origin: string,
): Promise<{ blob: Blob; filename: string }> {
  const caption = formatPostcardCaption({
    address,
    ringClass: app.spec?.ringClass ?? 'great',
    dayFraction: address.t,
    origin,
  });
  const filename = postcardFilename(caption.title, caption.clock);

  // 1. Prefer render-worker offscreen captureFrame (works reliably with transferred OffscreenCanvas).
  if (app.render && typeof app.render.send === 'function' && typeof app.render.on === 'function') {
    const capture = createWorkerFrameCapture(app.render);
    try {
      const frame = await capture.provider({ scale: 1 });
      try {
        const composed = await composePostcardBlob(frame.source, frame.width, frame.height, {
          scale: 1,
          caption,
          embedUrl: caption.fullUrl,
        });
        return { blob: composed.blob, filename };
      } finally {
        try {
          frame.release?.();
        } catch {
          // Ignore frame release errors.
        }
      }
    } catch {
      // Fall through to canvas.toBlob fallback below.
    } finally {
      try {
        capture.dispose();
      } catch {
        // Ignore capture disposal errors.
      }
    }
  }

  // 2. Direct canvas fallback (e.g. non-transferred canvas or test harness).
  const canvas =
    (app as { canvas?: HTMLCanvasElement }).canvas ??
    (typeof document !== 'undefined' ? document.querySelector('canvas') : null);
  if (canvas && typeof canvas.toBlob === 'function') {
    try {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/png'),
      );
      if (blob) return { blob, filename };
    } catch {
      // Tainted or detached canvas; fall through to error below.
    }
  }

  throw new Error('Unable to capture screenshot from live canvas');
}

async function defaultActivateLiveSync(app: App, livePath: string): Promise<() => void> {
  const cleanups: Array<() => void> = [];
  const runCleanups = () => {
    for (const fn of cleanups.splice(0).reverse()) {
      try {
        fn();
      } catch {
        // Ignore teardown failures.
      }
    }
  };
  try {
    const [{ attachSharedWorldSync }, { attachLivePresence }] = await Promise.all([
      import('../shared-world/boot.ts'),
      import('../live-presence/boot.ts'),
    ]);
    const syncCtrl = attachSharedWorldSync(app, { pathname: livePath });
    cleanups.push(() => syncCtrl.stop());
    const presenceCtrl = attachLivePresence(app, { pathname: livePath });
    // Make the sharing player visible right away so friends opening the invite link see them.
    try {
      presenceCtrl.setVisibility('public');
    } catch {
      // Keep going even if visibility toggle fails before socket opens.
    }
    cleanups.push(() => presenceCtrl.stop());
    return runCleanups;
  } catch (err) {
    runCleanups();
    throw err;
  }
}

/**
 * 1-Click Screenshot & Share (`#5323` Item #1):
 * captures a crisp PNG from the live WebGPU canvas and invokes `navigator.share({ files })`
 * when supported, with clean fallback to `navigator.share({ title, text, url })` + PNG download + copy.
 */
export async function captureAndShareScreenshot(
  app: App,
  address: WorldAddress,
  deps: ShareActionDeps = {},
): Promise<ShareScreenshotResult> {
  const safeDeps: ShareActionDeps =
    deps && typeof deps === 'object' && !Array.isArray(deps) ? deps : {};
  const origin = resolveOrigin(safeDeps.origin);
  const currentAddress = resolveLiveAddress(app, address);
  const rawAddrPath = formatAddress(currentAddress);
  const safeAddrPath =
    rawAddrPath.startsWith('/') && !rawAddrPath.startsWith('//') ? rawAddrPath : '/';
  const url = new URL(safeAddrPath, origin).href;
  const nav =
    safeDeps.navigator ??
    (typeof navigator !== 'undefined' ? (navigator as unknown as ShareNavigatorLike) : undefined);
  const doc = safeDeps.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const download = safeDeps.downloadBlob ?? ((blob, name) => defaultDownloadBlob(blob, name, doc));
  const capture = safeDeps.capturePngBlob ?? defaultCapturePngBlob;

  const captured = await capture(app, currentAddress, origin);
  const blob = captured.blob;
  const filename = sanitizeShareLabel(captured.filename, 'arcward-screenshot.png');
  const safeRing = sanitizeShareLabel(currentAddress.ring, 'ring');
  const title = `Arcward — ${safeRing}`;
  const text = `Exploring ${safeRing} on Arcward`;

  const safeDownload = () => {
    try {
      download(blob, filename);
    } catch {
      // Isolate download DOM/popup errors so clipboard URL copy still runs.
    }
  };

  if (nav && typeof nav.share === 'function' && nav.webdriver !== true) {
    const pngFile =
      typeof File === 'function' ? new File([blob], filename, { type: 'image/png' }) : null;
    let canShareFile = false;
    if (pngFile && typeof nav.canShare === 'function') {
      try {
        canShareFile = Boolean(nav.canShare({ files: [pngFile] }));
      } catch {
        canShareFile = false;
      }
    }
    if (pngFile && canShareFile) {
      const fileShare = await invokeNativeWebShare(
        nav,
        { files: [pngFile], title, text, url },
        safeDeps.shareTimeoutMs,
      );
      if (fileShare === 'shared') return { outcome: 'shared-file', filename, url };
      if (fileShare === 'aborted') return { outcome: 'cancelled', filename, url };
    }

    safeDownload();
    const linkShare = await invokeNativeWebShare(
      nav,
      { title, text, url },
      safeDeps.shareTimeoutMs,
    );
    if (linkShare === 'shared') return { outcome: 'shared-link', filename, url };
    if (linkShare === 'aborted') return { outcome: 'downloaded', filename, url, copiedUrl: false };
  } else {
    safeDownload();
  }

  let copiedUrl = false;
  if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
    try {
      await nav.clipboard.writeText(url);
      copiedUrl = true;
    } catch {
      // Clipboard denied; PNG download still succeeded.
    }
  }
  return { outcome: 'downloaded', filename, url, copiedUrl };
}

/**
 * 1-Click Share Live Location (`#5323` Item #2):
 * builds a canonical `/w/<ring>/...` join URL at the exact current location, updates the browser
 * URL in place, lazily activates `/w/` shared-world & live-presence sync so friends spawn right
 * beside you, and shares/copies the join URL.
 */
export async function activateAndShareLiveLocation(
  app: App,
  address: WorldAddress,
  state: LiveLocationState,
  deps: ShareActionDeps = {},
): Promise<ShareLiveLocationResult> {
  const safeDeps: ShareActionDeps =
    deps && typeof deps === 'object' && !Array.isArray(deps) ? deps : {};
  const alreadyActivated = Boolean(state?.alreadyActivated);
  const origin = resolveOrigin(safeDeps.origin);
  const currentAddress = resolveLiveAddress(app, address);
  const { path, url, liveAddress } = buildLiveLocationLink(origin, currentAddress);

  // Update browser URL in place without reloading so the player stays at their exact vista.
  const hist = safeDeps.history ?? (typeof history !== 'undefined' ? history : undefined);
  try {
    hist?.replaceState(null, '', path);
  } catch {
    // Ignore restricted history environments (e.g. sandboxed iframe / test stub).
  }
  try {
    (app as { address: WorldAddress }).address = liveAddress;
  } catch {
    // Ignore read-only test app stubs.
  }

  let liveSyncActivated = alreadyActivated || Boolean(currentAddress.shared);
  if (!alreadyActivated) {
    try {
      const activator = safeDeps.activateLiveSync ?? defaultActivateLiveSync;
      const cleanup = await activator(app, path);
      try {
        state?.onActivated?.(cleanup);
      } catch {
        // Isolate callback errors while preserving liveSyncActivated status.
      }
      liveSyncActivated = true;
    } catch {
      // Even if sync activation fails offline, still share the canonical /w/ link.
    }
  }

  const nav =
    safeDeps.navigator ??
    (typeof navigator !== 'undefined' ? (navigator as unknown as ShareNavigatorLike) : undefined);
  const safeRing = sanitizeShareLabel(liveAddress.ring, 'ring');

  const liveShare = await invokeNativeWebShare(
    nav,
    {
      title: `Join me live on Arcward — ${safeRing}`,
      text: `Meet me at my live location in /w/${safeRing} on Arcward`,
      url,
    },
    safeDeps.shareTimeoutMs,
  );
  if (liveShare === 'shared') return { outcome: 'shared', url, liveSyncActivated };
  if (liveShare === 'aborted') return { outcome: 'cancelled', url, liveSyncActivated };

  if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
    try {
      await nav.clipboard.writeText(url);
      return { outcome: 'copied', url, liveSyncActivated };
    } catch {
      // Fall through to inline selectable box fallback.
    }
  }

  return { outcome: 'fallback', url, liveSyncActivated };
}

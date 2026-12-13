// Lazy screenshot capture and live `/w/` multiplayer share handlers for `panels/share` (#5374).
import { formatAddress } from '@arcward/address';
import type { UiApi, UiState } from '../../types.ts';

const STANDALONE_SHARE_TIMEOUT_MS = 12_000;

export function resolveShareHref(origin: string, path: string): string {
  try {
    const u = new URL(path, origin);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return path;
    return u.href;
  } catch {
    return path;
  }
}

/** The canonical live multiplayer `/w/<ring>/...` join URL at the exact current location and view. */
export function liveShareUrl(origin: string, address: Parameters<typeof formatAddress>[0]): string {
  if (!address || typeof address !== 'object' || Array.isArray(address)) return '/';
  const existingFlags = Array.isArray(address.flags) ? address.flags : [];
  const mergedFlags = [...new Set([...existingFlags, 'live-presence', 'shared-edits'])];
  return resolveShareHref(
    origin,
    formatAddress({
      ...address,
      shared: true,
      flags: mergedFlags,
    }),
  );
}

function isAbortError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError',
  );
}

type StandaloneShareAttempt = 'shared' | 'aborted' | 'unavailable';

async function invokeStandaloneShare(
  nav:
    | (Navigator & { share?: (data: ShareData) => Promise<void>; webdriver?: boolean })
    | undefined,
  data: ShareData,
): Promise<StandaloneShareAttempt> {
  if (!nav || typeof nav.share !== 'function' || nav.webdriver === true) {
    return 'unavailable';
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const sharePromise = Promise.resolve(nav.share(data));
    void sharePromise.catch(() => {});
    const timedOut = await Promise.race([
      sharePromise.then(() => false as const),
      new Promise<true>((resolve) => {
        timer = setTimeout(() => resolve(true), STANDALONE_SHARE_TIMEOUT_MS);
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

function defaultScreenshotFilename(ring: string): string {
  const raw = typeof ring === 'string' ? ring : '';
  const safe = raw.replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '') || 'arcward';
  return `arcward-${safe}.png`;
}

function triggerStandaloneDownload(doc: Document, blob: Blob, filename: string): void {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
  const href = URL.createObjectURL(blob);
  const a = doc.createElement('a') as HTMLAnchorElement;
  a.href = href;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  try {
    doc.body?.append(a);
    a.click();
  } finally {
    a.remove();
    setTimeout(() => {
      try {
        if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(href);
      } catch {
        // ignore object URL revocation failures
      }
    }, 1000);
  }
}

interface ShareActionCtx {
  readonly api: UiApi;
  readonly state: UiState;
  readonly doc: Document;
  readonly win: Window | null;
  readonly field: HTMLInputElement;
  readonly getOrigin: () => string;
  readonly safeToast: (msg: string) => void;
  readonly showFallbackLink: (url: string, msg: string) => void;
  readonly isDestroyed: () => boolean;
}

/** Executes 1-click PNG screenshot capture & share (host adapter or standalone fallback). */
export async function runPhotoShare(ctx: ShareActionCtx): Promise<void> {
  const { api, state, doc, win, getOrigin, safeToast, isDestroyed } = ctx;
  try {
    if (api.shareScreenshot) {
      const result = await api.shareScreenshot(state.address);
      if (isDestroyed() || !result || typeof result !== 'object') return;
      if (result.outcome === 'shared-file') safeToast('Screenshot shared');
      else if (result.outcome === 'shared-link') safeToast('Screenshot saved & link shared');
      else if (result.outcome === 'downloaded') {
        safeToast(result.copiedUrl ? 'Screenshot saved & link copied' : 'Screenshot saved');
      }
      return;
    }
    const addr = state.address;
    const url =
      addr && typeof addr === 'object' && !Array.isArray(addr)
        ? resolveShareHref(getOrigin(), formatAddress(addr))
        : '/';
    const ringSlug = typeof state?.address?.ring === 'string' ? state.address.ring : 'arcward';
    const filename = defaultScreenshotFilename(ringSlug);
    const canvas = doc.querySelector('canvas') as HTMLCanvasElement | null;
    if (!canvas || typeof canvas.toBlob !== 'function') {
      safeToast('Screenshot unavailable');
      return;
    }
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png'),
    );
    if (isDestroyed()) return;
    if (!blob) {
      safeToast('Screenshot unavailable');
      return;
    }
    const nav = (win?.navigator ?? globalThis.navigator) as
      | (Navigator & {
          webdriver?: boolean;
          share?: (data: ShareData) => Promise<void>;
          canShare?: (data?: ShareData) => boolean;
        })
      | undefined;
    const title = `Arcward — ${ringSlug}`;
    const text = `Exploring ${ringSlug} on Arcward`;
    if (nav && typeof nav.share === 'function' && nav.webdriver !== true) {
      const file =
        typeof File === 'function' ? new File([blob], filename, { type: 'image/png' }) : null;
      if (file && typeof nav.canShare === 'function' && nav.canShare({ files: [file] })) {
        const fileShare = await invokeStandaloneShare(nav, { files: [file], title, text, url });
        if (fileShare === 'shared') {
          if (!isDestroyed()) safeToast('Screenshot shared');
          return;
        }
        if (fileShare === 'aborted') return;
      }
      triggerStandaloneDownload(doc, blob, filename);
      const linkShare = await invokeStandaloneShare(nav, { title, text, url });
      if (linkShare === 'shared') {
        if (!isDestroyed()) safeToast('Screenshot saved & link shared');
        return;
      }
      if (linkShare === 'aborted') {
        if (!isDestroyed()) safeToast('Screenshot saved');
        return;
      }
    } else {
      triggerStandaloneDownload(doc, blob, filename);
    }
    try {
      await (api.copyText ? api.copyText(url) : navigator.clipboard.writeText(url));
      if (!isDestroyed()) safeToast('Screenshot saved & link copied');
    } catch {
      if (!isDestroyed()) safeToast('Screenshot saved');
    }
  } catch (err) {
    if (!isDestroyed() && !isAbortError(err)) safeToast('Screenshot failed');
  }
}

/** Executes 1-click live `/w/` multiplayer link share & clipboard copy fallback. */
export async function runLiveShare(ctx: ShareActionCtx, liveBtn: HTMLButtonElement): Promise<void> {
  const { api, state, win, field, getOrigin, safeToast, showFallbackLink, isDestroyed } = ctx;
  try {
    if (api.shareLiveLocation) {
      const result = await api.shareLiveLocation(state.address);
      if (isDestroyed() || !result || typeof result !== 'object') return;
      if (result.liveSyncActivated) {
        liveBtn.setAttribute('aria-pressed', 'true');
      }
      if (result.outcome === 'shared') {
        field.hidden = true;
        safeToast('Live location shared');
      } else if (result.outcome === 'copied') {
        field.hidden = true;
        safeToast('Live /w/ link copied');
      } else if (result.outcome === 'fallback' && typeof result.url === 'string') {
        showFallbackLink(result.url, 'Copy the live link from the box');
      }
      return;
    }
    const url = liveShareUrl(getOrigin(), state.address);
    const ringSlug = typeof state?.address?.ring === 'string' ? state.address.ring : 'arcward';
    liveBtn.setAttribute('aria-pressed', 'true');
    const nav = (win?.navigator ?? globalThis.navigator) as
      | (Navigator & { share?: (data: ShareData) => Promise<void>; webdriver?: boolean })
      | undefined;
    const liveShare = await invokeStandaloneShare(nav, {
      title: `Join me on Arcward — ${ringSlug}`,
      text: `Meet me live in /w/${ringSlug} on Arcward`,
      url,
    });
    if (liveShare === 'shared') {
      if (!isDestroyed()) {
        field.hidden = true;
        safeToast('Live location shared');
      }
      return;
    }
    if (liveShare === 'aborted') return;
    try {
      await (api.copyText ? api.copyText(url) : navigator.clipboard.writeText(url));
      if (!isDestroyed()) {
        field.hidden = true;
        safeToast('Live /w/ link copied');
      }
    } catch {
      if (!isDestroyed()) showFallbackLink(url, 'Copy the live link from the box');
    }
  } catch (err) {
    if (!isDestroyed() && !isAbortError(err)) safeToast('Live share failed');
  }
}

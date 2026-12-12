// The "this browser cannot run Arcward" screen (task mobile-quality-tier): shown full screen
// when there is no WebGPU, no adapter, or the GPU device was lost for good. It names the
// browser to use and shows the link that was opened, so it can be copied into that browser.
// Plain DOM, no innerHTML: the link is the page's own URL and goes in as text.

/** Why the game cannot run here (obs event `quality.unsupported`). */
export type UnsupportedReason = 'no-webgpu' | 'no-adapter' | 'device-lost';

/**
 * The first Chrome with WebGPU on Android (Chrome 121, January 2024; Android 12 or later
 * with a Qualcomm or ARM GPU). Desktop Chrome has had it since 113.
 */
export const CHROME_ANDROID_MIN = 121;
export const CHROME_DESKTOP_MIN = 113;

export interface BrowserInfo {
  /** Android, from the user agent. */
  readonly android: boolean;
  /** iPhone or iPad. */
  readonly ios: boolean;
  /** Chrome's major version, if this is Chrome (not another Chromium browser's own number). */
  readonly chrome?: number;
}

/** Reads what the message needs from a user agent string. */
export function browserInfo(userAgent: string): BrowserInfo {
  const ua = typeof userAgent === 'string' ? userAgent : '';
  const android = /Android/i.test(ua);
  const ios = /iPhone|iPad|iPod/i.test(ua);
  const m = /(?:Chrome|CriOS)\/(\d+)/.exec(ua);
  const info: { android: boolean; ios: boolean; chrome?: number } = { android, ios };
  if (m && !/Edg|OPR|SamsungBrowser/.test(ua)) info.chrome = Number(m[1]);
  return info;
}

/** Maps the render worker's `fatal` reason to one of ours; undefined for other failures. */
export function classifyFatal(reason: string): UnsupportedReason | undefined {
  if (typeof reason !== 'string') return undefined;
  if (/device lost|could not be recreated|DXGI_ERROR_DEVICE_(?:REMOVED|HUNG|RESET)/i.test(reason)) {
    return 'device-lost';
  }
  if (/no WebGPU adapter/i.test(reason)) return 'no-adapter';
  if (/WebGPU is not available/i.test(reason)) return 'no-webgpu';
  return undefined;
}

/** The words on the screen. */
export function unsupportedText(
  reason: UnsupportedReason,
  browser: BrowserInfo,
): { title: string; body: string; advice: string } {
  const safeBrowser: BrowserInfo =
    browser && typeof browser === 'object' && !Array.isArray(browser)
      ? browser
      : { android: false, ios: false };
  const chromeVer =
    typeof safeBrowser.chrome === 'number' && Number.isFinite(safeBrowser.chrome)
      ? safeBrowser.chrome
      : undefined;
  const title =
    reason === 'device-lost' ? 'The graphics stopped working' : 'This browser cannot run Arcward';
  const body =
    reason === 'no-webgpu'
      ? 'Arcward draws its world with WebGPU, and this browser does not offer it.'
      : reason === 'no-adapter'
        ? 'This browser has WebGPU, but it would not give Arcward a graphics adapter on this device.'
        : 'The graphics device was lost and could not be brought back.';
  let advice: string;
  if (reason === 'device-lost') {
    advice =
      'Close some other tabs or apps and reload. If it keeps happening, try lower quality by adding ?q=low to the link.';
  } else if (safeBrowser.ios) {
    advice =
      'Arcward is built for Chrome on Android first. On an iPhone or iPad, WebGPU depends on the iOS version: try it on an Android phone or a computer with Chrome.';
  } else if (safeBrowser.android) {
    advice =
      chromeVer !== undefined && chromeVer < CHROME_ANDROID_MIN
        ? `Update Chrome: this is Chrome ${chromeVer}, and WebGPU needs Chrome ${CHROME_ANDROID_MIN} or newer (on Android 12 or newer).`
        : `Open the link below in Chrome ${CHROME_ANDROID_MIN} or newer on Android 12 or newer.`;
  } else {
    advice =
      chromeVer !== undefined && chromeVer < CHROME_DESKTOP_MIN
        ? `Update Chrome: this is Chrome ${chromeVer}, and WebGPU needs Chrome ${CHROME_DESKTOP_MIN} or newer.`
        : `Open the link below in Chrome ${CHROME_DESKTOP_MIN} or newer (or Edge) on a computer with a supported graphics card, or in Chrome on Android.`;
  }
  return { title, body, advice };
}

export const UNSUPPORTED_ID = 'quality-unsupported';

/**
 * Shows the screen (once; a second call updates the words). Returns a function that
 * removes it.
 */
export function showUnsupported(
  doc: Document,
  opts: { reason: UnsupportedReason; href: string; browser: BrowserInfo },
): () => void {
  if (!doc || typeof doc.createElement !== 'function') return () => {};
  const safeOpts: Partial<{ reason: UnsupportedReason; href: string; browser: BrowserInfo }> =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const reason: UnsupportedReason =
    safeOpts.reason === 'no-adapter' || safeOpts.reason === 'device-lost'
      ? safeOpts.reason
      : 'no-webgpu';
  const text = unsupportedText(reason, safeOpts.browser ?? { android: false, ios: false });
  doc.getElementById?.(UNSUPPORTED_ID)?.remove();
  const root = doc.createElement('div');
  root.id = UNSUPPORTED_ID;
  root.setAttribute('role', 'alert');
  root.dataset.reason = reason;
  root.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:2147483000',
    'display:flex',
    'flex-direction:column',
    'justify-content:center',
    'gap:1rem',
    'padding:max(1.5rem, env(safe-area-inset-top)) 1.5rem',
    'box-sizing:border-box',
    'background:#05070b',
    'color:#e8ecf2',
    'font:16px/1.5 system-ui, sans-serif',
    'overflow:auto',
  ].join(';');

  const h = doc.createElement('h1');
  h.textContent = text.title;
  h.style.cssText = 'margin:0;font-size:1.4rem;font-weight:600';
  const p1 = doc.createElement('p');
  p1.textContent = text.body;
  p1.style.margin = '0';
  const p2 = doc.createElement('p');
  p2.textContent = text.advice;
  p2.style.margin = '0';

  const row = doc.createElement('div');
  row.style.cssText = 'display:flex;gap:0.5rem;max-width:40rem';
  const href = typeof safeOpts.href === 'string' ? safeOpts.href : '';
  const link = doc.createElement('input');
  link.type = 'text';
  link.readOnly = true;
  link.value = href;
  link.setAttribute('aria-label', 'The link you opened');
  link.style.cssText =
    'flex:1;min-width:0;padding:0.6rem;border-radius:6px;border:1px solid #3a4352;background:#10151d;color:inherit;font:inherit;font-size:0.9rem';
  link.addEventListener('focus', () => link.select());
  const copy = doc.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Copy link';
  copy.style.cssText =
    'padding:0.6rem 1rem;border-radius:6px;border:0;background:#3b6fd8;color:#fff;font:inherit;min-height:44px';
  copy.addEventListener('click', () => {
    link.select();
    const clip = (globalThis.navigator as Navigator | undefined)?.clipboard;
    if (clip && typeof clip.writeText === 'function') {
      try {
        void Promise.resolve(clip.writeText(href)).then(
          () => {
            copy.textContent = 'Copied';
          },
          () => {},
        );
      } catch {
        // Ignore synchronous clipboard permission errors.
      }
    }
  });
  row.append(link, copy);
  root.append(h, p1, p2, row);
  (doc.body ?? doc.documentElement)?.append(root);
  return () => {
    try {
      root.remove();
    } catch {
      // Ignore removal errors on detached/disposed documents.
    }
  };
}

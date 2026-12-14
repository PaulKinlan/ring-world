// Lightweight Service Worker registration helper called from `apps/web/src/main.ts`.
// Zero heavy workspace imports (cold-boot bundle-diet safe). Registers `/sw.js` with
// `updateViaCache: 'none'` after page load so deploys propagate immediately without
// contending with WebGPU / worker startup, and fails silently in unsupported/private modes.

import { toTrustedScriptUrl } from './skeleton/trusted-types.ts';

export const SW_SCRIPT_URL = '/sw.js';
export const SW_SCOPE = '/';

export interface ServiceWorkerRegisterOptions {
  readonly scriptUrl?: string;
  readonly scope?: string;
  readonly buildId?: string;
  readonly navigator?: {
    readonly serviceWorker?: {
      register(
        scriptURL: string,
        options?: { readonly scope?: string; readonly updateViaCache?: 'imports' | 'all' | 'none' },
      ): Promise<ServiceWorkerRegistration>;
    };
  } | null;
  readonly window?: {
    readonly isSecureContext?: boolean;
    readonly location?: {
      readonly hostname?: string;
      readonly pathname?: string;
      readonly search?: string;
    };
    addEventListener?: (
      type: string,
      listener: () => void,
      options?: { readonly once?: boolean },
    ) => void;
  } | null;
  readonly document?: {
    readonly readyState?: string;
  } | null;
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]';
}

function readBuildId(override?: string): string {
  if (typeof override === 'string' && override.trim().length > 0) return override.trim();
  const fromEnv = (import.meta as { env?: { ARCWARD_BUILD?: string } }).env?.ARCWARD_BUILD;
  return typeof fromEnv === 'string' && fromEnv.trim().length > 0 ? fromEnv.trim() : 'dev';
}

/**
 * Returns `true` when the page should register `/sw.js`:
 * - Service Worker API exists and page is a secure context (or localhost).
 * - Not on `/admin` paths.
 * - Not opted out via `?no-sw=1` or `?sw=0`.
 * - Not in Vite dev mode (`ARCWARD_BUILD === 'dev'`) unless explicitly opted in via `?sw=1`.
 */
export function shouldRegisterServiceWorker(opts: ServiceWorkerRegisterOptions = {}): boolean {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const nav =
    safeOpts.navigator !== undefined
      ? safeOpts.navigator
      : typeof globalThis.navigator !== 'undefined'
        ? globalThis.navigator
        : null;
  if (!nav?.serviceWorker || typeof nav.serviceWorker.register !== 'function') {
    return false;
  }

  const win =
    safeOpts.window !== undefined
      ? safeOpts.window
      : typeof globalThis.window !== 'undefined'
        ? globalThis.window
        : null;
  const loc = win?.location;
  const hostname = typeof loc?.hostname === 'string' ? loc.hostname : '';
  const secure = win?.isSecureContext === true || isLoopbackHost(hostname);
  if (!secure) return false;

  const pathname = typeof loc?.pathname === 'string' ? loc.pathname.toLowerCase() : '/';
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return false;

  const params = new URLSearchParams(typeof loc?.search === 'string' ? loc.search : '');
  const noSw = params.get('no-sw');
  const swParam = params.get('sw');
  if (noSw === '1' || noSw === 'true' || swParam === '0' || swParam === 'off') {
    return false;
  }

  const buildId = readBuildId(safeOpts.buildId);
  if (buildId === 'dev' && swParam !== '1' && swParam !== 'true') {
    return false;
  }

  return true;
}

/**
 * Registers the COOP/COEP-safe Service Worker (`/sw.js`) after `load` (or immediately when
 * already loaded). Never throws — returns `null` if skipped or if registration fails.
 */
export function registerServiceWorker(
  opts: ServiceWorkerRegisterOptions = {},
): Promise<ServiceWorkerRegistration | null> {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  if (!shouldRegisterServiceWorker(safeOpts)) {
    return Promise.resolve(null);
  }

  const nav =
    safeOpts.navigator !== undefined
      ? safeOpts.navigator
      : typeof globalThis.navigator !== 'undefined'
        ? globalThis.navigator
        : null;
  const swContainer = nav?.serviceWorker;
  if (!swContainer || typeof swContainer.register !== 'function') {
    return Promise.resolve(null);
  }

  const win =
    safeOpts.window !== undefined
      ? safeOpts.window
      : typeof globalThis.window !== 'undefined'
        ? globalThis.window
        : null;
  const doc =
    safeOpts.document !== undefined
      ? safeOpts.document
      : typeof globalThis.document !== 'undefined'
        ? globalThis.document
        : null;

  const scriptUrl =
    typeof safeOpts.scriptUrl === 'string' && safeOpts.scriptUrl.startsWith('/')
      ? safeOpts.scriptUrl
      : SW_SCRIPT_URL;
  const scope =
    typeof safeOpts.scope === 'string' && safeOpts.scope.startsWith('/')
      ? safeOpts.scope
      : SW_SCOPE;

  const doRegister = (): Promise<ServiceWorkerRegistration | null> => {
    try {
      return swContainer
        .register(toTrustedScriptUrl(scriptUrl) as unknown as string, {
          scope,
          updateViaCache: 'none',
        })
        .catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  };

  if (doc?.readyState === 'complete' || !win || typeof win.addEventListener !== 'function') {
    return doRegister();
  }

  return new Promise<ServiceWorkerRegistration | null>((resolve) => {
    let settled = false;
    const run = () => {
      if (settled) return;
      settled = true;
      void doRegister().then(resolve);
    };
    try {
      win.addEventListener?.('load', run, { once: true });
    } catch {
      run();
    }
  });
}

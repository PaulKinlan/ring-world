// Arcward Trusted Types policy (#5918).
// Routes every production ScriptURL (`new Worker`, `navigator.serviceWorker.register`) and
// Script (`<script type="speculationrules">.textContent`) sink through the single `arcward`
// policy so report-only CSP reports drop to zero and Trusted Types enforcement can ship.

const ARCWARD_TRUSTED_TYPES_POLICY = 'arcward';

const MAX_SPECULATION_SCRIPT_CHARS = 16_384;
const SENTINEL_ORIGIN = 'https://arcward.invalid';
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c)/i;
const CLOSING_TAG_RE = /<\//;
const GLOBAL_POLICY_SYM = Symbol.for('__arcwardTrustedTypesPolicy');

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

interface TrustedScriptURLLike {
  toString(): string;
}

interface TrustedScriptLike {
  toString(): string;
}

interface TrustedTypePolicyLike {
  readonly name: string;
  createScriptURL(input: string): TrustedScriptURLLike;
  createScript(input: string): TrustedScriptLike;
}

interface TrustedTypePolicyFactoryLike {
  createPolicy(
    policyName: string,
    policyOptions: {
      createScriptURL?: (input: string) => string;
      createScript?: (input: string) => string;
    },
  ): TrustedTypePolicyLike;
}

interface TrustedTypesPolicyOptions {
  readonly trustedTypes?: TrustedTypePolicyFactoryLike | null;
  readonly origin?: string | null;
  readonly isDev?: boolean;
}

const policyCache = new WeakMap<TrustedTypePolicyFactoryLike, TrustedTypePolicyLike>();

function defaultIsDev(): boolean {
  try {
    return Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
  } catch {
    return false;
  }
}

function resolveBaseOrigin(explicitOrigin?: string | null): { origin: string; synthetic: boolean } {
  const candidate =
    explicitOrigin !== undefined
      ? explicitOrigin
      : typeof globalThis.location?.origin === 'string'
        ? globalThis.location.origin
        : null;
  if (typeof candidate === 'string' && candidate.length > 0 && candidate !== 'null') {
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new TypeError(`Trusted Types: invalid base origin "${candidate}"`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new TypeError(`Trusted Types: unsupported base protocol "${parsed.protocol}"`);
    }
    return { origin: parsed.origin, synthetic: false };
  }
  return { origin: SENTINEL_ORIGIN, synthetic: true };
}

/**
 * Validates that `input` is a same-origin Arcward script URL under `/assets/` or `/sw.js`
 * (plus `/src/` and `/@fs/` in Vite dev/Vitest mode when `isDev` is true). Rejects external origins,
 * protocol-relative URLs, `javascript:`, `data:`, `blob:`, `file:`, credentials, and traversal.
 */
function validateArcwardScriptUrl(
  input: string | URL,
  opts: { readonly origin?: string | null; readonly isDev?: boolean } = {},
): string {
  const raw = input instanceof URL ? input.href : input;
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new TypeError('Trusted Types: script URL must be a non-empty string');
  }
  if (raw !== raw.trim() || hasControlChar(raw) || raw.includes('\\')) {
    throw new TypeError('Trusted Types: script URL contains forbidden characters');
  }

  const { origin: baseOrigin, synthetic } = resolveBaseOrigin(opts.origin);
  if (synthetic && (!raw.startsWith('/') || raw.startsWith('//'))) {
    throw new TypeError(`Trusted Types: rejected absolute/non-root script URL "${raw}"`);
  }

  let parsed: URL;
  try {
    parsed = new URL(raw, baseOrigin);
  } catch {
    throw new TypeError(`Trusted Types: malformed script URL "${raw}"`);
  }

  if (parsed.origin !== baseOrigin) {
    throw new TypeError(`Trusted Types: rejected cross-origin script URL "${parsed.origin}"`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new TypeError(`Trusted Types: rejected protocol "${parsed.protocol}"`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new TypeError('Trusted Types: rejected URL credentials');
  }
  if (parsed.hash !== '' || ENCODED_TRAVERSAL_RE.test(parsed.pathname)) {
    throw new TypeError(`Trusted Types: rejected unsafe path "${parsed.pathname}"`);
  }

  const isDev = opts.isDev ?? defaultIsDev();
  const p = parsed.pathname;
  const isProdAllowed =
    (p === '/sw.js' && parsed.search === '') ||
    (p.startsWith('/assets/') && p.length > '/assets/'.length && (isDev || parsed.search === ''));
  const isDevAllowed =
    isDev &&
    ((p.startsWith('/src/') && p.length > '/src/'.length) ||
      (p.startsWith('/@fs/') && p.length > '/@fs/'.length));

  if (!isProdAllowed && !isDevAllowed) {
    throw new TypeError(`Trusted Types: script URL "${p}" is outside /assets/ and /sw.js`);
  }

  return raw;
}

/**
 * Validates that `input` is a pure JSON Speculation Rules payload (`prefetch` / `prerender`
 * arrays only, bounded size, no closing tags) before creating a `TrustedScript`.
 */
function validateArcwardSpeculationScript(input: string): string {
  if (
    typeof input !== 'string' ||
    input.length === 0 ||
    input.length > MAX_SPECULATION_SCRIPT_CHARS ||
    CLOSING_TAG_RE.test(input)
  ) {
    throw new TypeError('Trusted Types: invalid speculation rules script payload');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    throw new TypeError('Trusted Types: speculation rules script must be valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('Trusted Types: speculation rules payload must be a JSON object');
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) {
    throw new TypeError('Trusted Types: speculation rules object cannot be empty');
  }
  for (const [key, val] of entries) {
    if (key !== 'prefetch' && key !== 'prerender') {
      throw new TypeError(`Trusted Types: unexpected speculation rules key "${key}"`);
    }
    if (!Array.isArray(val) || val.some((rule) => !rule || typeof rule !== 'object')) {
      throw new TypeError(`Trusted Types: speculation rules "${key}" must be an array of rules`);
    }
  }
  return input;
}

function getDefaultFactory(): TrustedTypePolicyFactoryLike | null {
  const candidate = (globalThis as { trustedTypes?: unknown }).trustedTypes;
  if (
    candidate &&
    typeof candidate === 'object' &&
    typeof (candidate as TrustedTypePolicyFactoryLike).createPolicy === 'function'
  ) {
    return candidate as TrustedTypePolicyFactoryLike;
  }
  return null;
}

/**
 * Returns the cached `arcward` `TrustedTypePolicy`, creating it lazily once per factory.
 * Returns `null` cleanly when `trustedTypes` is unavailable (Node tests, unsupported browsers).
 */
function getArcwardTrustedTypesPolicy(
  opts: TrustedTypesPolicyOptions = {},
): TrustedTypePolicyLike | null {
  const factory = opts.trustedTypes !== undefined ? opts.trustedTypes : getDefaultFactory();
  if (!factory) return null;

  const useGlobalSlot =
    opts.trustedTypes === undefined && opts.origin === undefined && opts.isDev === undefined;
  const cached = policyCache.get(factory);
  if (cached) return cached;

  if (useGlobalSlot) {
    const existing = (globalThis as Record<symbol, unknown>)[GLOBAL_POLICY_SYM] as
      | TrustedTypePolicyLike
      | undefined;
    if (existing && typeof existing.createScriptURL === 'function') {
      policyCache.set(factory, existing);
      return existing;
    }
  }

  const policy = factory.createPolicy(ARCWARD_TRUSTED_TYPES_POLICY, {
    createScriptURL: (input) => validateArcwardScriptUrl(input, opts),
    createScript: (input) => validateArcwardSpeculationScript(input),
  });
  policyCache.set(factory, policy);
  if (useGlobalSlot) {
    (globalThis as Record<symbol, unknown>)[GLOBAL_POLICY_SYM] = policy;
  }
  return policy;
}

/**
 * Validates `url` and wraps it as a `TrustedScriptURL` via the `arcward` policy when
 * Trusted Types are available; returns the validated string otherwise.
 */
export function toTrustedScriptUrl(
  url: string | URL,
  opts: TrustedTypesPolicyOptions = {},
): TrustedScriptURLLike | string {
  const validated = validateArcwardScriptUrl(url, opts);
  const policy = getArcwardTrustedTypesPolicy(opts);
  return policy ? policy.createScriptURL(validated) : validated;
}

/**
 * Validates `script` as a Speculation Rules JSON payload and wraps it as a `TrustedScript`
 * via the `arcward` policy when Trusted Types are available; returns the validated string otherwise.
 */
export function toTrustedSpeculationScript(
  script: string,
  opts: TrustedTypesPolicyOptions = {},
): TrustedScriptLike | string {
  const validated = validateArcwardSpeculationScript(script);
  const policy = getArcwardTrustedTypesPolicy(opts);
  return policy ? policy.createScript(validated) : validated;
}

/**
 * Instantiates an ES-module `Worker` after validating and wrapping `url` through the
 * `arcward` Trusted Types policy.
 */
export function createTrustedModuleWorker(
  url: string | URL,
  name: string,
  opts: TrustedTypesPolicyOptions = {},
): Worker {
  return new Worker(toTrustedScriptUrl(url, opts) as unknown as string, {
    type: 'module',
    name,
  });
}

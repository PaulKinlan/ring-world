// Progressive Speculation Rules injector (#4797).
// Prefetches same-origin `/r/*` and `/w/*` ring/world links at `moderate` eagerness (on hover
// or pointerdown) when the browser natively supports `<script type="speculationrules">`.
// Uses `prefetch` (never `prerender`, which would duplicate WebGPU/SAB workers in the background),
// respects Data Saver (`navigator.connection.saveData`), skips `/admin`, and uses `textContent`
// (zero `innerHTML`).

import { toTrustedSpeculationScript } from './trusted-types.ts';

export const SPECULATION_RULES_ATTR = 'data-arcward-speculation';
export const SPECULATION_RULES_ID = 'ring-links';

export interface SpeculationRulesDocumentLike {
  readonly head?: { appendChild(node: unknown): unknown } | null;
  querySelector?(selector: string): unknown;
  createElement?(tagName: string): {
    type: string;
    textContent: string | null;
    setAttribute(name: string, value: string): void;
  };
}

export interface SpeculationRulesOptions {
  readonly document?: SpeculationRulesDocumentLike | null;
  readonly location?: { readonly pathname?: string; readonly search?: string } | null;
  readonly navigator?: { readonly connection?: { readonly saveData?: boolean } | null } | null;
  readonly scriptSupports?: ((type: string) => boolean) | null;
}

/** Builds the deterministic Speculation Rules configuration for same-origin `/r/*` and `/w/*` links. */
export function buildSpeculationRules(): {
  readonly prefetch: readonly [
    {
      readonly source: 'document';
      readonly where: {
        readonly and: readonly [
          {
            readonly or: readonly [
              { readonly href_matches: '/r/*' },
              { readonly href_matches: '/w/*' },
            ];
          },
          { readonly not: { readonly href_matches: '/admin*' } },
          { readonly not: { readonly selector_matches: '[data-no-speculate]' } },
        ];
      };
      readonly eagerness: 'moderate';
    },
  ];
} {
  return {
    prefetch: [
      {
        source: 'document',
        where: {
          and: [
            { or: [{ href_matches: '/r/*' }, { href_matches: '/w/*' }] },
            { not: { href_matches: '/admin*' } },
            { not: { selector_matches: '[data-no-speculate]' } },
          ],
        },
        eagerness: 'moderate',
      },
    ],
  };
}

/** Serializes the Speculation Rules payload cleanly for `<script type="speculationrules">`. */
export function buildSpeculationRulesJson(): string {
  return JSON.stringify(buildSpeculationRules());
}

function supportsSpeculationRules(customSupports?: ((type: string) => boolean) | null): boolean {
  try {
    if (typeof customSupports === 'function') {
      return customSupports('speculationrules') === true;
    }
    const ctor = (globalThis as { HTMLScriptElement?: { supports?: (type: string) => boolean } })
      .HTMLScriptElement;
    return typeof ctor?.supports === 'function' && ctor.supports('speculationrules') === true;
  } catch {
    return false;
  }
}

/**
 * True when Speculation Rules prefetching is natively supported and permitted:
 * - `HTMLScriptElement.supports('speculationrules') === true`
 * - Not on `/admin` paths
 * - Not opted out via `?no-speculate=1` / `?speculate=0`
 * - Not under Data Saver (`navigator.connection.saveData === true`)
 */
export function shouldInjectSpeculationRules(opts: SpeculationRulesOptions = {}): boolean {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  if (!supportsSpeculationRules(safeOpts.scriptSupports)) {
    return false;
  }

  const nav =
    safeOpts.navigator !== undefined
      ? safeOpts.navigator
      : typeof globalThis.navigator !== 'undefined'
        ? (globalThis.navigator as SpeculationRulesOptions['navigator'])
        : null;
  try {
    if (nav?.connection?.saveData === true) return false;
  } catch {
    // Ignore restricted navigator.connection getters.
  }

  const loc =
    safeOpts.location !== undefined
      ? safeOpts.location
      : typeof globalThis.location !== 'undefined'
        ? globalThis.location
        : null;
  const pathname = typeof loc?.pathname === 'string' ? loc.pathname.toLowerCase() : '/';
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return false;

  const params = new URLSearchParams(typeof loc?.search === 'string' ? loc.search : '');
  const noSpec = params.get('no-speculate');
  const spec = params.get('speculate');
  if (noSpec === '1' || noSpec === 'true' || spec === '0' || spec === 'off') {
    return false;
  }

  return true;
}

/**
 * Progressively injects a single idempotent `<script type="speculationrules">` tag into
 * `document.head`. Returns `true` when active (injected or already present), `false` when
 * unsupported, opted out, or skipped. Never throws.
 */
export function injectSpeculationRules(opts: SpeculationRulesOptions = {}): boolean {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  if (!shouldInjectSpeculationRules(safeOpts)) {
    return false;
  }
  const doc =
    safeOpts.document !== undefined
      ? safeOpts.document
      : typeof globalThis.document !== 'undefined'
        ? (globalThis.document as unknown as SpeculationRulesDocumentLike)
        : null;
  if (
    !doc?.head ||
    typeof doc.head.appendChild !== 'function' ||
    typeof doc.createElement !== 'function'
  ) {
    return false;
  }
  try {
    if (
      typeof doc.querySelector === 'function' &&
      doc.querySelector(`script[${SPECULATION_RULES_ATTR}="${SPECULATION_RULES_ID}"]`)
    ) {
      return true;
    }
    const script = doc.createElement('script');
    script.type = 'speculationrules';
    script.setAttribute(SPECULATION_RULES_ATTR, SPECULATION_RULES_ID);
    script.textContent = toTrustedSpeculationScript(
      buildSpeculationRulesJson(),
    ) as unknown as string;
    doc.head.appendChild(script);
    return true;
  } catch {
    return false;
  }
}

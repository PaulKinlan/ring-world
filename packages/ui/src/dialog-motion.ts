// Shared progressive `@starting-style` modal `<dialog>` motion & `content-visibility: auto`
// stylesheet builders (#4799). Pure internal UI helper — zero `!important`, zero `.aw-ui[hidden]`.

/** Scrollable card/row selector + estimated block height for `content-visibility: auto`. */
export interface ContentVisibilityRule {
  readonly selector: string;
  readonly intrinsicHeightPx: number;
}

/**
 * Progressive `@starting-style` fade-in for open modal `<dialog>`s when motion is not reduced.
 * Uses pure GPU-composited `opacity` (no `scale` transform) so touch-target geometry (`>= 36px`)
 * and `getBoundingClientRect()` assertions remain exact from frame 0 on `showModal()`.
 * Callers still list their dialog selector in `@media (prefers-reduced-motion: reduce)` with
 * `transition: none; animation: none; scale: none;`.
 */
export function dialogEntryMotionCss(dialogSelector: string): string {
  return `@media (prefers-reduced-motion: no-preference) {
  ${dialogSelector}[open] {
    opacity: 1;
    transition: opacity 0.16s ease;
  }
  @starting-style {
    ${dialogSelector}[open] {
      opacity: 0.01;
    }
  }
}`;
}

/**
 * Progressive `@supports (content-visibility: auto)` rules for long scrollable lists/grids
 * so off-screen rows skip layout and paint work until scrolled into view.
 */
export function contentVisibilityCss(rules: readonly ContentVisibilityRule[]): string {
  if (rules.length === 0) return '';
  const blocks = rules
    .map(
      ({ selector, intrinsicHeightPx }) => `  ${selector} {
    content-visibility: auto;
    contain-intrinsic-size: auto ${intrinsicHeightPx}px;
  }`,
    )
    .join('\n');
  return `@supports (content-visibility: auto) {\n${blocks}\n}`;
}

/**
 * Combined progressive `@starting-style` dialog entry motion plus optional off-screen
 * `content-visibility: auto` list optimizations, intended for placement before
 * `@media (prefers-reduced-motion: reduce)` and `@media (forced-colors: active)`.
 */
export function progressiveDialogCss(
  dialogSelector: string,
  listRules: readonly ContentVisibilityRule[] = [],
): string {
  const parts = [dialogEntryMotionCss(dialogSelector)];
  if (listRules.length > 0) parts.push(contentVisibilityCss(listRules));
  return parts.join('\n');
}

const DIALOG_FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function isVisibleFocusable(el: HTMLElement): boolean {
  if (el.hidden || el.closest('[hidden]') !== null || el.tabIndex < 0) return false;
  if (typeof getComputedStyle === 'function') {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

/**
 * Keeps keyboard `Tab` / `Shift+Tab` focus wrapped cleanly inside an open `<dialog>` in both
 * `showModal()` top-layer mode and non-`:modal` fallbacks (#5283).
 */
export function handleDialogTabTrap(ev: KeyboardEvent, dialog: HTMLDialogElement): boolean {
  if (!dialog.open || ev.key !== 'Tab' || ev.ctrlKey || ev.metaKey || ev.altKey) return false;
  const focusables = [...dialog.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR)].filter(
    isVisibleFocusable,
  );
  if (focusables.length === 0) return false;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (!first || !last) return false;
  const active = dialog.ownerDocument?.activeElement as HTMLElement | null;
  if (!dialog.contains(active) || (ev.shiftKey && active === first)) {
    ev.preventDefault();
    (ev.shiftKey ? last : first).focus();
    return true;
  }
  if (!ev.shiftKey && active === last) {
    ev.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

// Shared progressive `@starting-style` modal `<dialog>` motion & `content-visibility: auto`
// stylesheet builders (#4799). Pure internal UI helper — zero `!important`, zero `.aw-ui[hidden]`.

/** Scrollable card/row selector + estimated block height for `content-visibility: auto`. */
export interface ContentVisibilityRule {
  readonly selector: string;
  readonly intrinsicHeightPx: number;
}

/**
 * Progressive `@starting-style` fade + subtle scale-in for open modal `<dialog>`s
 * when motion is not reduced. Using center-anchored `scale` rather than downward `translate`
 * avoids pushing viewport-filling dialogs past the bottom viewport edge during frame-0 transitions.
 * Callers still list their dialog selector in `@media (prefers-reduced-motion: reduce)` with
 * `transition: none; animation: none; scale: none;`.
 */
export function dialogEntryMotionCss(dialogSelector: string): string {
  return `@media (prefers-reduced-motion: no-preference) {
  ${dialogSelector}[open] {
    opacity: 1;
    scale: 1;
    transition: opacity 0.16s ease, scale 0.16s ease;
  }
  @starting-style {
    ${dialogSelector}[open] {
      opacity: 0.01;
      scale: 0.985;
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

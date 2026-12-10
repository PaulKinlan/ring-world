// Pure layout helpers for `?flags=worldgen-notable-features` debug overlay.
const LABEL_MARGIN_X = 8;
const LABEL_MIN_Y = 17; // 8 px viewport margin + half of the 18 px callout box height.
const BADGE_HEIGHT = 22;
const BADGE_MARGIN_BOTTOM = 12;

/** Stacking order kept strictly below `.aw-ui` (`z-index: 10`) so HUD panels stay on top. */
export const OVERLAY_Z_INDEX = 5;

function normZero(n: number): number {
  return n === 0 ? 0 : n;
}

/** Clamps a callout label's top-left `x` and vertical-center `y` inside the overlay canvas. */
export function clampFeatureLabelPos(
  anchorX: number,
  anchorY: number,
  boxW: number,
  cssW: number,
  cssH: number,
): readonly [number, number] {
  const safeAx = Number.isFinite(anchorX) ? anchorX : 0;
  const safeAy = Number.isFinite(anchorY) ? anchorY : 0;
  const safeBoxW = Number.isFinite(boxW) && boxW > 0 ? boxW : 0;
  const safeCssW = Number.isFinite(cssW) && cssW > 0 ? cssW : 0;
  const safeCssH = Number.isFinite(cssH) && cssH > 0 ? cssH : 0;
  const maxX = Math.max(LABEL_MARGIN_X, Math.floor(safeCssW - safeBoxW - LABEL_MARGIN_X));
  const maxY = Math.max(LABEL_MIN_Y, Math.floor(safeCssH - LABEL_MIN_Y));
  const lx = normZero(
    Math.min(Math.max(Math.round(safeAx - safeBoxW * 0.5), LABEL_MARGIN_X), maxX),
  );
  const ly = normZero(Math.min(Math.max(Math.round(safeAy - 14), LABEL_MIN_Y), maxY));
  return [lx, ly];
}

/** Places the compact density summary badge centered along the bottom edge, clear of corner panels and the top-center strip. */
export function computeBadgeRect(
  badgeW: number,
  cssW: number,
  cssH: number,
): readonly [number, number, number, number] {
  const safeBadgeW = Number.isFinite(badgeW) && badgeW > 0 ? badgeW : 0;
  const safeCssW = Number.isFinite(cssW) && cssW > 0 ? cssW : 0;
  const safeCssH = Number.isFinite(cssH) && cssH > 0 ? cssH : 0;
  const maxX = Math.max(LABEL_MARGIN_X, Math.floor(safeCssW - safeBadgeW - LABEL_MARGIN_X));
  const bx = normZero(
    Math.min(Math.max(Math.round((safeCssW - safeBadgeW) * 0.5), LABEL_MARGIN_X), maxX),
  );
  const by = normZero(
    Math.max(LABEL_MARGIN_X, Math.floor(safeCssH - BADGE_HEIGHT - BADGE_MARGIN_BOTTOM)),
  );
  return [bx, by, safeBadgeW, BADGE_HEIGHT];
}

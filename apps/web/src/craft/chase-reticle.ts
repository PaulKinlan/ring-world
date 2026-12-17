// Minimal, feather-light chase-target steering reticle + craft flight-vector chevron (#7184).
// Shows the player's aim ring at screen center while a tilted chevron tracks where the Flycycle
// or Personal Ship nose is currently curving & banking. Zero innerHTML, pointer-events: none,
// canonical HUD z-ladder, Clean View, forced-colors, and prefers-reduced-motion compliant.
import type { MountedCraftTier } from '@arcward/core';

const CHASE_RETICLE_STYLE_ID = 'aw-craft-chase-reticle-styles';
const CHASE_RETICLE_ELEMENT_ID = 'aw-craft-chase-reticle';

export const CHASE_RETICLE_CSS = `
.aw-craft-reticle {
  box-sizing: border-box;
  position: fixed;
  inset: 0;
  z-index: var(--aw-z-hud-pill, 15);
  pointer-events: none;
  user-select: none;
}
html.aw-clean .aw-craft-reticle,
body.aw-clean .aw-craft-reticle,
.aw-clean .aw-craft-reticle,
.aw-ui.aw-clean .aw-craft-reticle,
body:has(.aw-ui.aw-clean) .aw-craft-reticle {
  display: none;
}
.aw-craft-reticle-aim {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 22px;
  height: 22px;
  margin-left: -11px;
  margin-top: -11px;
  border: 1.5px solid rgba(226, 238, 255, 0.45);
  border-radius: 999px;
  box-shadow: 0 0 8px rgba(0, 0, 0, 0.35);
}
.aw-craft-reticle[data-craft="flycycle"] .aw-craft-reticle-aim {
  border-color: rgba(251, 191, 36, 0.5);
}
.aw-craft-reticle[data-craft="ship"] .aw-craft-reticle-aim {
  border-color: rgba(56, 189, 248, 0.55);
}
.aw-craft-reticle[data-freelook="true"] .aw-craft-reticle-aim,
.aw-craft-reticle[data-freelook="true"] .aw-craft-reticle-nose {
  opacity: 0.18;
}
.aw-craft-reticle-nose {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 26px;
  height: 10px;
  margin-left: -13px;
  margin-top: -5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  transform-origin: center center;
}
.aw-craft-reticle-wing {
  display: block;
  width: 8px;
  height: 2px;
  border-radius: 2px;
  background: rgba(248, 251, 255, 0.85);
  box-shadow: 0 0 4px rgba(0, 0, 0, 0.5);
}
.aw-craft-reticle[data-craft="flycycle"] .aw-craft-reticle-wing {
  background: rgba(251, 191, 36, 0.9);
}
.aw-craft-reticle[data-craft="ship"] .aw-craft-reticle-wing {
  background: rgba(125, 211, 252, 0.92);
}
.aw-craft-reticle-dot {
  display: block;
  width: 3px;
  height: 3px;
  border-radius: 999px;
  background: rgba(248, 251, 255, 0.92);
}
@media (prefers-reduced-motion: reduce) {
  .aw-craft-reticle-aim,
  .aw-craft-reticle-nose {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-craft-reticle-aim {
    border-color: CanvasText;
    box-shadow: none;
  }
  .aw-craft-reticle-wing,
  .aw-craft-reticle-dot {
    background: CanvasText;
    box-shadow: none;
  }
}
`;

const styleRefCounts = new WeakMap<Document, number>();

function acquireReticleStyles(doc: Document): () => void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (prev === 0 && typeof doc.createElement === 'function') {
    try {
      if (!doc.getElementById?.(CHASE_RETICLE_STYLE_ID)) {
        const style = doc.createElement('style');
        style.id = CHASE_RETICLE_STYLE_ID;
        style.textContent = CHASE_RETICLE_CSS;
        (doc.head ?? doc.documentElement)?.appendChild?.(style);
      }
    } catch {
      // Ignore synthetic document style failures.
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = styleRefCounts.get(doc) ?? 0;
    if (cur <= 1) {
      styleRefCounts.delete(doc);
      try {
        doc.getElementById?.(CHASE_RETICLE_STYLE_ID)?.remove?.();
      } catch {
        // Ignore teardown failures on stub documents.
      }
    } else {
      styleRefCounts.set(doc, cur - 1);
    }
  };
}

interface ChaseReticleHandle {
  update(
    visible: boolean,
    tier: MountedCraftTier | null,
    aimLeadYawRad: number,
    aimLeadPitchRad: number,
    craftRollRad: number,
    freeLookActive: boolean,
  ): void;
  dispose(): void;
}

const RAD_TO_DEG = 180 / Math.PI;
const PX_PER_RAD = 260;
const MAX_OFFSET_PX = 130;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Creates a lazy DOM chase-target steering reticle (mounts only while visible in Flycycle/Ship).
 */
export function createChaseReticle(doc?: Document | null): ChaseReticleHandle {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  let root: HTMLElement | null = null;
  let nose: HTMLElement | null = null;
  let releaseStyles: (() => void) | null = null;

  const unmount = (): void => {
    if (!root) return;
    try {
      root.remove();
    } catch {
      // Ignore synthetic DOM removal errors.
    }
    root = null;
    nose = null;
    releaseStyles?.();
    releaseStyles = null;
  };

  const ensureMounted = (): boolean => {
    if (root) return true;
    if (!targetDoc || typeof targetDoc.createElement !== 'function') return false;
    // Guard against duplicate reticles when multiple model bridges coexist in tests.
    if (targetDoc.getElementById?.(CHASE_RETICLE_ELEMENT_ID)) return false;
    releaseStyles = acquireReticleStyles(targetDoc);

    const el = targetDoc.createElement('div');
    el.id = CHASE_RETICLE_ELEMENT_ID;
    el.className = 'aw-craft-reticle';
    el.setAttribute('aria-hidden', 'true');

    const aim = targetDoc.createElement('div');
    aim.className = 'aw-craft-reticle-aim';

    const noseEl = targetDoc.createElement('div');
    noseEl.className = 'aw-craft-reticle-nose';
    const leftWing = targetDoc.createElement('span');
    leftWing.className = 'aw-craft-reticle-wing';
    const dot = targetDoc.createElement('span');
    dot.className = 'aw-craft-reticle-dot';
    const rightWing = targetDoc.createElement('span');
    rightWing.className = 'aw-craft-reticle-wing';
    noseEl.append(leftWing, dot, rightWing);

    el.append(aim, noseEl);
    (targetDoc.body ?? targetDoc.documentElement)?.appendChild?.(el);
    root = el;
    nose = noseEl;
    return true;
  };

  return {
    update(visible, tier, aimLeadYawRad, aimLeadPitchRad, craftRollRad, freeLookActive) {
      if (!visible || !tier) {
        unmount();
        return;
      }
      if (!ensureMounted() || !root || !nose) return;
      root.setAttribute('data-craft', tier);
      root.setAttribute('data-freelook', freeLookActive ? 'true' : 'false');
      // Nose marker lags opposite the camera aim lead: turning right (+aimLeadYaw) places the
      // craft nose left of center (-dx) while tilted right (+roll) as it sweeps into the ring.
      const dx = Number.isFinite(aimLeadYawRad)
        ? clamp(-aimLeadYawRad * PX_PER_RAD, -MAX_OFFSET_PX, MAX_OFFSET_PX)
        : 0;
      const dy = Number.isFinite(aimLeadPitchRad)
        ? clamp(aimLeadPitchRad * PX_PER_RAD, -MAX_OFFSET_PX, MAX_OFFSET_PX)
        : 0;
      const rollDeg = Number.isFinite(craftRollRad) ? clamp(craftRollRad * RAD_TO_DEG, -70, 70) : 0;
      nose.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) rotate(${rollDeg.toFixed(1)}deg)`;
    },
    dispose() {
      unmount();
    },
  };
}

// ?flags=oneill-cylinder (#2219 Option A):
// Interactive O'Neill cylinder habitat switcher (Island Three, Rama, Open Ring) backed by
// closed analytic end-cap discs in SkyPass & HifiSkyPass (`ends: 'caps'`).
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  buildOneillCylinderRingSpec,
  ONEILL_CYLINDER_FLAG,
  ONEILL_CYLINDER_PRESETS,
  type OneillCylinderPresetId,
} from '@arcward/render';
import type { App } from '../app.ts';
import { timeForT } from '../world.ts';

export type CylinderSelection = OneillCylinderPresetId | 'open';

export interface OneillCylinderController {
  readonly selection: CylinderSelection;
  select(next: CylinderSelection): void;
  stop(): void;
}

const STYLE_ID = 'aw-oneill-cylinder-style';
const CSS = `
.aw-oneill-pill {
  position: fixed;
  top: 64px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 24;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 999px;
  background: rgba(10, 14, 22, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #edf2f8;
  font: 500 12px/1.2 system-ui, -apple-system, sans-serif;
  backdrop-filter: blur(8px);
  pointer-events: auto;
  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.35);
}
.aw-clean .aw-oneill-pill,
body:has(.aw-ui.aw-clean) .aw-oneill-pill {
  display: none;
}
.aw-oneill-label {
  padding: 0 4px;
  color: rgba(237, 242, 248, 0.76);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  font-size: 10px;
}
.aw-oneill-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  color: inherit;
  border-radius: 999px;
  padding: 4px 10px;
  font: inherit;
  cursor: pointer;
}
.aw-oneill-btn:hover {
  background: rgba(255, 255, 255, 0.14);
}
.aw-oneill-btn:focus-visible {
  outline: 2px solid #9bd2ff;
  outline-offset: 2px;
}
.aw-oneill-btn[aria-pressed="true"] {
  background: rgba(126, 196, 255, 0.24);
  border-color: rgba(155, 210, 255, 0.72);
  color: #ffffff;
}
@media (forced-colors: active) {
  .aw-oneill-pill,
  .aw-oneill-btn {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-oneill-btn[aria-pressed="true"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
`;

function ensureStyle(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.appendChild(style);
}

/** Parses optional `?cylinder=` / `?preset=` / `?bands=` query override (defaults to `'rama'`). */
export function resolveInitialCylinderSelection(search: string | undefined): CylinderSelection {
  if (!search) return 'rama';
  try {
    const params = new URLSearchParams(search);
    const raw = (params.get('cylinder') ?? params.get('preset'))?.trim().toLowerCase();
    if (raw === 'island-three-banded') return 'island-three-banded';
    if (raw === 'island-three') {
      const bands = Number(params.get('bands'));
      return Number.isFinite(bands) && bands >= 2 ? 'island-three-banded' : 'island-three';
    }
    if (raw === 'rama') return 'rama';
    if (raw === 'open') return 'open';
    const bands = Number(params.get('bands'));
    if (Number.isFinite(bands) && bands >= 2) return 'island-three-banded';
  } catch {
    // Ignore malformed query strings and fall back to Rama.
  }
  return 'rama';
}

function buildSelectionSpec(base: RingSpec, sel: CylinderSelection): RingSpec {
  if (sel === 'open') return base;
  // Keep `terrainSafeCircumference: true` (C = 262,144 m = 1 level-12 tile) until
  // `packages/render/src/terrain/{select,pass}.ts` derive a dynamic CDLOD root level below
  // `MAX_TILE_LEVEL = 12` for small closed cylinders (`tilesAround(12, 20_480)` throws).
  // Live `oneill-habitat-v1` & `oneill-banded-v1` dispatch (#2535) already scales interior
  // relief to <= 0.15 * R, so preserve `base.oceanFraction` rather than flooding 85% of land.
  return buildOneillCylinderRingSpec(base, sel, { terrainSafeCircumference: true });
}

function axialCameraPose(sel: CylinderSelection): {
  readonly sFrac?: number;
  readonly u: number;
  readonly h: number;
  readonly look: readonly [number, number];
} {
  if (sel === 'rama') {
    return { u: 0, h: 4_800, look: [Math.PI / 2, 0.06] };
  }
  if (sel === 'island-three-banded') {
    // Center in Land Strip 0 (sNorm = 1/12) looking down the +u axis slightly upward so the
    // +W/2 end-cap, flanking deep-space window strips, 45° solar mirrors, and overhead land
    // strips all frame symmetrically.
    return { sFrac: 1 / 12, u: -2_000, h: 1_400, look: [Math.PI / 2, 0.14] };
  }
  return { u: 0, h: 2_200, look: [Math.PI / 2, 0.06] };
}

export interface AttachOneillCylinderOptions {
  readonly document?: Document;
  readonly search?: string;
}

/** Attaches the O'Neill cylinder habitat switcher and activates the requested closed cylinder preset. */
export function attachOneillCylinder(
  app: App,
  opts: AttachOneillCylinderOptions = {},
): OneillCylinderController {
  const doc = opts.document ?? globalThis.document;
  const search = opts.search ?? globalThis.location?.search ?? '';
  let stopped = false;
  let selection: CylinderSelection = resolveInitialCylinderSelection(search);
  let baseSpec: RingSpec | undefined = app?.spec;
  const buttons = new Map<CylinderSelection, HTMLButtonElement>();
  let pill: HTMLDivElement | null = null;

  const syncButtons = (): void => {
    for (const [id, btn] of buttons) {
      btn.setAttribute('aria-pressed', id === selection ? 'true' : 'false');
    }
  };

  const applySelection = (next: CylinderSelection): void => {
    if (stopped || !app || typeof app !== 'object') return;
    selection = next;
    syncButtons();
    if (!baseSpec && app.spec) baseSpec = app.spec;
    const base = baseSpec;
    if (!base || !app.address || typeof app.updateRing !== 'function') return;

    const spec = buildSelectionSpec(base, next);
    let currentView: ReturnType<NonNullable<App['readCurrentView']>> = null;
    try {
      currentView = app.readCurrentView?.() ?? null;
    } catch {
      currentView = null;
    }
    const pose = axialCameraPose(next);
    const sAbs = pose.sFrac !== undefined ? spec.circumferenceM * pose.sFrac : undefined;
    const spawn =
      next === 'open' && currentView !== null
        ? { ...currentView.pos }
        : {
            ts0: sAbs !== undefined ? Math.floor(sAbs / TILE_BASE_M) : (currentView?.pos.ts0 ?? 0),
            s: sAbs !== undefined ? sAbs % TILE_BASE_M : (currentView?.pos.s ?? 0),
            u: pose.u,
            h: pose.h,
          };
    const look = next === 'open' && currentView !== null ? currentView.look : pose.look;
    const dayFrac = app.address.t ?? 0.42;
    const timeS = timeForT(spec, spawn, dayFrac);
    const mode = next === 'open' ? (currentView?.mode ?? 'fly') : 'fly';

    app.updateRing({
      spec,
      address: app.address,
      spawn,
      look,
      timeS,
      altM: spawn.h,
      mode,
      fromClass: app.spec?.ringClass ?? base.ringClass,
      toClass: spec.ringClass,
      keepView: false,
    });
    if (next !== 'open') {
      app.sim?.send({ v: 1, type: 'setMode', mode: 'fly' });
    }
  };

  if (doc?.body && typeof doc.createElement === 'function') {
    ensureStyle(doc);
    const root = doc.createElement('div');
    root.className = 'aw-oneill-pill';
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', 'O’Neill cylinder habitat preset');
    root.dataset.flag = ONEILL_CYLINDER_FLAG;

    const label = doc.createElement('span');
    label.className = 'aw-oneill-label';
    label.textContent = 'Cylinder';
    root.appendChild(label);

    const choices: ReadonlyArray<readonly [CylinderSelection, string, string]> = [
      [
        'island-three-banded',
        ONEILL_CYLINDER_PRESETS['island-three-banded'].label,
        ONEILL_CYLINDER_PRESETS['island-three-banded'].summary,
      ],
      [
        'island-three',
        ONEILL_CYLINDER_PRESETS['island-three'].label,
        ONEILL_CYLINDER_PRESETS['island-three'].summary,
      ],
      ['rama', ONEILL_CYLINDER_PRESETS.rama.label, ONEILL_CYLINDER_PRESETS.rama.summary],
      ['open', 'Open Ring', 'Restore the original open ring with rim walls'],
    ];

    for (const [id, text, title] of choices) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-oneill-btn';
      btn.textContent = text;
      btn.title = title;
      btn.dataset.cylinder = id;
      btn.setAttribute('aria-pressed', id === selection ? 'true' : 'false');
      btn.addEventListener('click', () => applySelection(id));
      buttons.set(id, btn);
      root.appendChild(btn);
    }

    doc.body.appendChild(root);
    pill = root;
  }

  const started = app?.started;
  if (started && typeof started.then === 'function') {
    void started.then((ok) => {
      if (stopped || !ok) return;
      if (!baseSpec && app.spec) baseSpec = app.spec;
      if (selection !== 'open') applySelection(selection);
    });
  } else if (baseSpec && selection !== 'open') {
    applySelection(selection);
  }

  return {
    get selection() {
      return selection;
    },
    select(next) {
      applySelection(next);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      pill?.remove();
      pill = null;
      buttons.clear();
    },
  };
}

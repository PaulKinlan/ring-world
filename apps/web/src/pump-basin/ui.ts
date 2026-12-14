// Accessible DOM UI control for `?flags=pump-basin` (#5988, design 55).
// Strictly zero `innerHTML`, Clean View (`aw-clean`) compliant, z-ladder compliant.
import type { PumpBasinView } from '@arcward/sim';

export const PUMP_BASIN_STYLE_ID = 'aw-pump-basin-style';

const STYLE_CSS = `
.aw-pump-basin{pointer-events:auto;box-sizing:border-box;max-width:min(320px,calc(100dvw - 24px));padding:8px 11px;
  border-radius:10px;border:1px solid rgba(220,235,255,.22);background:rgba(12,16,24,.84);
  color:#e8eef6;font:12px/1.4 system-ui,sans-serif;position:fixed;bottom:14px;right:14px;
  z-index:var(--aw-z-hud-pill, 15)}
.aw-pump-basin[open]{z-index:var(--aw-z-hud-popover, 50)}
.aw-pump-basin[data-hud-slot="area"]{position:relative;bottom:auto;right:auto}
.aw-pump-basin summary{cursor:pointer;min-height:28px;display:flex;align-items:center;font-weight:600}
.aw-pump-basin .aw-pump-row{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.aw-pump-basin button{cursor:pointer;min-height:30px;padding:4px 9px;border-radius:6px;
  border:1px solid rgba(255,255,255,.24);background:rgba(255,255,255,.08);color:inherit;
  font:inherit}
@media (max-width:640px),(pointer:coarse){
  .aw-pump-basin summary,.aw-pump-basin button{min-height:44px;padding:6px 12px}
}
@media (prefers-reduced-motion:reduce){
  .aw-pump-basin,.aw-pump-basin summary,.aw-pump-basin button{transition:none;animation:none}
}
@media (forced-colors:active){
  .aw-pump-basin{background:Canvas;color:CanvasText;border-color:CanvasText}
  .aw-pump-basin button{background:ButtonFace;color:ButtonText;border-color:ButtonText}
  .aw-pump-basin button:disabled{color:GrayText;border-color:GrayText}
  .aw-pump-basin.aw-pump-basin [role=status]{color:CanvasText}
  .aw-pump-basin button:focus-visible,.aw-pump-basin summary:focus-visible{outline:2px solid Highlight}
}
.aw-pump-basin button:hover:not(:disabled){background:rgba(255,255,255,.16)}
.aw-pump-basin button:disabled{opacity:.5;cursor:not-allowed}
.aw-pump-basin button:focus-visible,.aw-pump-basin summary:focus-visible{
  outline:2px solid #7fc3ff;outline-offset:2px}
.aw-pump-basin [role=status]{margin:6px 0 0;min-height:1.3em;color:#d6f5c9}
.aw-pump-basin[hidden]{display:none}
html.aw-clean .aw-pump-basin.aw-pump-basin,body.aw-clean .aw-pump-basin.aw-pump-basin,body:has(.aw-ui.aw-clean) .aw-pump-basin.aw-pump-basin{
  display:none}
`;

interface PumpBasinUiHandlers {
  onWorkStep(): void;
  onOverlook(): void;
  onWaypoint(): void;
}

interface PumpBasinUi {
  update(view: PumpBasinView | null): void;
  say(msg: string): void;
  destroy(): void;
}

function formatStepName(actionId: string | null): string {
  if (!actionId) return 'Pump running';
  const clean = actionId.replace(/-/g, ' ').trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : 'Work step';
}

export function mountPumpBasinUi(doc: Document, handlers: PumpBasinUiHandlers): PumpBasinUi {
  const head = doc.head ?? doc.documentElement;
  if (head && !doc.getElementById(PUMP_BASIN_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = PUMP_BASIN_STYLE_ID;
    style.textContent = STYLE_CSS;
    head.appendChild(style);
  }

  const root = doc.createElement('details');
  root.className = 'aw-pump-basin';
  root.open = false;

  const summary = doc.createElement('summary');
  summary.textContent = 'Pump Basin #1';
  root.appendChild(summary);

  const info = doc.createElement('div');
  info.setAttribute('data-pump-role', 'metrics');
  info.textContent = 'Resolving basin…';
  root.appendChild(info);

  const row = doc.createElement('div');
  row.className = 'aw-pump-row';

  const stepBtn = doc.createElement('button');
  stepBtn.type = 'button';
  stepBtn.textContent = 'Repair step';
  stepBtn.addEventListener('click', () => handlers.onWorkStep());

  const overlookBtn = doc.createElement('button');
  overlookBtn.type = 'button';
  overlookBtn.textContent = 'Ridge view';
  overlookBtn.addEventListener('click', () => handlers.onOverlook());

  const wpBtn = doc.createElement('button');
  wpBtn.type = 'button';
  wpBtn.textContent = 'Waypoint';
  wpBtn.addEventListener('click', () => handlers.onWaypoint());

  row.append(stepBtn, overlookBtn, wpBtn);
  root.appendChild(row);

  const status = doc.createElement('div');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  root.appendChild(status);

  let destroyed = false;
  let shellObserver: MutationObserver | null = null;

  const mountIntoArea = (): boolean => {
    if (destroyed || typeof doc.querySelector !== 'function') return false;
    const area = doc.querySelector('.aw-area.aw-bottom-right');
    if (!area) return false;
    root.setAttribute('data-hud-slot', 'area');
    const privacy =
      typeof area.querySelector === 'function'
        ? area.querySelector('[data-panel="telemetry-notice"]')
        : null;
    if (privacy && typeof area.insertBefore === 'function') {
      area.insertBefore(root, privacy);
    } else if (root.parentElement !== area) {
      area.appendChild(root);
    }
    shellObserver?.disconnect();
    shellObserver = null;
    return true;
  };

  if (!mountIntoArea()) {
    (doc.body ?? doc.documentElement)?.appendChild(root);
    if (typeof MutationObserver === 'function' && doc.body) {
      shellObserver = new MutationObserver(() => {
        mountIntoArea();
      });
      shellObserver.observe(doc.body, { childList: true, subtree: true });
    }
  }

  return {
    update(view) {
      if (!view?.supported) {
        root.hidden = true;
        return;
      }
      root.hidden = false;
      const pct = Math.round(view.fillProgress * 100);
      const depth = view.maxDepthM.toFixed(2);
      if (view.completed) {
        summary.textContent = view.atOverflowEquilibrium
          ? 'Pump Basin #1 (Full)'
          : `Pump Basin #1 (Filling ${pct}%)`;
        info.textContent = `Level +${depth} m above floor · Dist ${Math.round(view.distanceToSiteM)} m`;
        stepBtn.disabled = true;
        stepBtn.textContent = 'Running';
      } else {
        summary.textContent = `Pump Basin #1 (${view.workDone}/${view.workNeeded})`;
        info.textContent = `${formatStepName(view.currentStep)} · Dist ${Math.round(view.distanceToSiteM)} m`;
        stepBtn.disabled = !view.insideWorkZone || view.cooldownLeftS > 0;
        stepBtn.textContent =
          view.cooldownLeftS > 0
            ? `Reset (${Math.ceil(view.cooldownLeftS)}s)`
            : formatStepName(view.currentStep);
      }
    },
    say(msg) {
      status.textContent = msg;
    },
    destroy() {
      destroyed = true;
      shellObserver?.disconnect();
      shellObserver = null;
      root.remove();
    },
  };
}

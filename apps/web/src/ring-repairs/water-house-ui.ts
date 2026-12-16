// Accessible HUD card for the Water House solo encounter (`#6499`, `?flags=hero-landmarks,ring-repairs`).
// Zero innerHTML, zero !important, zero .aw-ui[hidden], Clean View safe, forced-colors safe,
// docked in `.aw-area.aw-bottom-left` (or bottom-left fallback) clear of `.aw-p-telemetry-notice`.
import type { WaterHouseSnapshot } from './water-house.ts';

export const WATER_HOUSE_STYLE_ID = 'aw-water-house-style';

const CSS = `
.aw-water-house{pointer-events:auto;box-sizing:border-box;width:fit-content;max-width:min(284px,calc(100dvw - 24px));
  padding:8px 10px;display:grid;gap:6px;font:12.5px/1.38 system-ui,-apple-system,sans-serif;
  color:#eef4ff;background:rgb(12 19 30 / .9);border:1px solid rgb(138 198 255 / .38);border-radius:10px;
  box-shadow:0 8px 22px rgb(0 0 0 / .4)}
.aw-water-house.aw-water-house-floating{position:fixed;left:12px;bottom:12px;z-index:var(--aw-z-hud-pill,15)}
.aw-water-house-head{display:grid;gap:2px}
.aw-water-house-title{margin:0;font:600 12.5px/1.3 system-ui,-apple-system,sans-serif;color:#d6ebff}
.aw-water-house-sub{margin:0;font-size:12px;color:#c2d4ea;overflow-wrap:anywhere}
.aw-water-house-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.aw-ui .aw-water-house button,.aw-water-house button,.aw-ui .aw-water-house-link,.aw-water-house-link{box-sizing:border-box;min-height:44px;padding:6px 10px;
  display:inline-flex;align-items:center;justify-content:center;font:600 12px/1.25 system-ui,-apple-system,sans-serif;
  color:#eef4ff;background:rgb(38 72 124 / .72);border:1px solid rgb(156 202 255 / .5);
  border-radius:8px;cursor:pointer;text-decoration:none}
.aw-ui .aw-water-house button:hover:not([aria-disabled="true"]),.aw-water-house button:hover:not([aria-disabled="true"]),.aw-water-house-link:hover{background:rgb(56 98 164 / .88)}
.aw-ui .aw-water-house button[aria-disabled="true"],.aw-water-house button[aria-disabled="true"]{opacity:.58;cursor:not-allowed}
.aw-ui .aw-water-house button:focus-visible,.aw-water-house button:focus-visible,.aw-water-house-link:focus-visible{
  outline:2px solid #9be6ff;outline-offset:2px}
.aw-water-house-scan{margin:0;padding:6px 8px;border-radius:7px;font-size:12px;line-height:1.38;max-height:84px;
  overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;
  color:#e4f1ff;background:rgb(255 255 255 / .06);border:1px solid rgb(156 202 255 / .24);overflow-wrap:anywhere}
.aw-water-house [role="status"]{margin:0;min-height:1.3em;font-size:12px;color:#bfecc8;overflow-wrap:anywhere}
.aw-water-house[hidden],.aw-water-house [hidden],
html.aw-clean .aw-water-house,body.aw-clean .aw-water-house,
body:has(.aw-ui.aw-clean) .aw-water-house,.aw-ui.aw-clean .aw-water-house,.aw-clean .aw-water-house{
  display:none}
@media (max-width: 640px) and (height > 520px) {
  /* In the stacked HUD, give the top rails the spare space instead of letting
     them push the encounter row below the safe area on first visit (#6781). */
  .aw-ui:has(.aw-bottom-left > .aw-water-house:not([hidden])) {
    grid-template-rows: minmax(0, 1fr) 0 auto auto;
    .aw-top-left, .aw-top-right { max-height: 100%; }
    /* Allow the full notice at 390x844 but leave space on shorter screens. */
    .aw-bottom-right { max-height: 40dvh; }
    .aw-area:not(.aw-bottom-left) {
      overflow-y: auto;
      overscroll-behavior: contain;
    }
    .aw-area:not(.aw-bottom-left) > * { flex-shrink: 0; }
  }
}
@media (prefers-reduced-motion:reduce){
  .aw-water-house,.aw-water-house *{transition:none;animation:none}
}
@media (forced-colors:active){
  .aw-water-house{background:Canvas;color:CanvasText;border:1px solid ButtonText}
  .aw-ui .aw-water-house button,.aw-ui .aw-water-house button:hover:not([aria-disabled="true"]),.aw-water-house button,.aw-water-house button:hover:not([aria-disabled="true"]),.aw-water-house-link,.aw-water-house-link:hover{background:ButtonFace;color:ButtonText;border:1px solid ButtonText}
  .aw-ui .aw-water-house button:focus-visible,.aw-water-house button:focus-visible,.aw-water-house-link:focus-visible{outline:2px solid Highlight;outline-offset:2px}
  .aw-water-house-scan{border:1px solid CanvasText}
}
`;

interface WaterHouseUiHandlers {
  onScan(): void;
  onWork(): void;
  onWaypoint(): void;
  onLookArch(): void;
}

export interface WaterHouseUi {
  readonly root: HTMLElement;
  update(snapshot: WaterHouseSnapshot | null): void;
  say(message: string): void;
  setScanOpen(open: boolean): void;
  destroy(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountWaterHouseUi(doc: Document, handlers: WaterHouseUiHandlers): WaterHouseUi {
  if (!doc.getElementById(WATER_HOUSE_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = WATER_HOUSE_STYLE_ID;
    style.textContent = CSS;
    doc.head.append(style);
  }

  let destroyed = false;
  let scanExpanded = false;
  let visible = false;
  let lastStatus = '';

  const root = el(doc, 'section', 'aw-water-house');
  root.dataset.role = 'water-house';
  root.setAttribute('aria-label', 'Water house encounter');
  root.hidden = true;

  const head = el(doc, 'div', 'aw-water-house-head');
  const titleEl = el(doc, 'h2', 'aw-water-house-title');
  const subEl = el(doc, 'p', 'aw-water-house-sub');
  head.append(titleEl, subEl);

  const actions = el(doc, 'div', 'aw-water-house-actions');

  const scanBtn = el(doc, 'button', undefined, 'Scan inlet');
  scanBtn.type = 'button';
  scanBtn.dataset.action = 'wh-scan';
  scanBtn.setAttribute('aria-expanded', 'false');
  scanBtn.addEventListener('click', () => {
    scanExpanded = !scanExpanded;
    scanBtn.setAttribute('aria-expanded', String(scanExpanded));
    scanReadoutEl.hidden = !scanExpanded;
    if (scanExpanded) handlers.onScan();
  });

  const workBtn = el(doc, 'button', undefined, 'Repair step');
  workBtn.type = 'button';
  workBtn.dataset.action = 'wh-work';
  workBtn.hidden = true;
  workBtn.addEventListener('click', () => {
    handlers.onWork();
  });

  const waypointBtn = el(doc, 'button', undefined, 'Set course');
  waypointBtn.type = 'button';
  waypointBtn.dataset.action = 'wh-waypoint';
  waypointBtn.hidden = true;
  waypointBtn.addEventListener('click', () => {
    handlers.onWaypoint();
  });

  const lookArchBtn = el(doc, 'button', undefined, 'Look at arch');
  lookArchBtn.type = 'button';
  lookArchBtn.dataset.action = 'wh-look-arch';
  lookArchBtn.hidden = true;
  lookArchBtn.addEventListener('click', () => {
    handlers.onLookArch();
  });

  const replayLink = el(doc, 'a', 'aw-water-house-link', 'Replay approach');
  replayLink.dataset.action = 'wh-replay';
  replayLink.hidden = true;

  actions.append(scanBtn, workBtn, waypointBtn, lookArchBtn, replayLink);

  const scanReadoutEl = el(doc, 'p', 'aw-water-house-scan');
  scanReadoutEl.dataset.role = 'wh-scan-readout';
  scanReadoutEl.hidden = true;

  const statusEl = el(doc, 'p');
  statusEl.dataset.role = 'wh-status';
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  root.append(head, actions, scanReadoutEl, statusEl);

  const attachToHost = (): void => {
    if (destroyed || !visible) {
      root.remove();
      return;
    }
    const bottomLeft = doc.querySelector<HTMLElement>('.aw-area.aw-bottom-left');
    if (bottomLeft) {
      root.classList.remove('aw-water-house-floating');
      const timePanel = bottomLeft.querySelector<HTMLElement>('.aw-p-time');
      if (root.parentElement !== bottomLeft) {
        if (timePanel) {
          bottomLeft.insertBefore(root, timePanel);
        } else {
          bottomLeft.append(root);
        }
      }
      return;
    }
    root.classList.add('aw-water-house-floating');
    if (doc.body && root.parentElement !== doc.body) {
      doc.body.append(root);
    }
  };

  const observer =
    typeof MutationObserver !== 'undefined' && doc.body
      ? new MutationObserver(() => {
          if (!destroyed && visible) attachToHost();
        })
      : null;
  if (observer && doc.body) {
    observer.observe(doc.body, { childList: true, subtree: true });
  }

  return {
    root,
    update(snapshot) {
      if (destroyed) return;
      if (!snapshot?.visible) {
        visible = false;
        root.hidden = true;
        root.remove();
        return;
      }
      visible = true;
      root.hidden = false;
      root.dataset.phase = snapshot.phase;
      if (titleEl.textContent !== snapshot.heading) titleEl.textContent = snapshot.heading;
      if (subEl.textContent !== snapshot.subtitle) subEl.textContent = snapshot.subtitle;
      if (scanReadoutEl.textContent !== snapshot.scanSummary) {
        scanReadoutEl.textContent = snapshot.scanSummary;
      }
      scanBtn.setAttribute('aria-expanded', String(scanExpanded));
      scanReadoutEl.hidden = !scanExpanded;

      const wasWorkFocused = doc.activeElement === workBtn;
      const showWork = !snapshot.completed && snapshot.inSiteRadius;
      workBtn.hidden = !showWork;
      workBtn.setAttribute('aria-disabled', String(!snapshot.canWork));
      if (workBtn.textContent !== snapshot.workActionLabel) {
        workBtn.textContent = snapshot.workActionLabel;
      }

      const showWaypoint = !snapshot.completed && !snapshot.inSiteRadius;
      waypointBtn.hidden = !showWaypoint;

      lookArchBtn.hidden = !snapshot.showLookArch;

      const showReplay = snapshot.completed;
      replayLink.hidden = !showReplay;
      if (showReplay && replayLink.getAttribute('href') !== snapshot.replayUrl) {
        replayLink.setAttribute('href', snapshot.replayUrl);
      }

      if (wasWorkFocused && workBtn.hidden) {
        const nextFocus = !lookArchBtn.hidden ? lookArchBtn : scanBtn;
        nextFocus.focus();
      }

      if (!lastStatus && snapshot.statusMessage) {
        lastStatus = snapshot.statusMessage;
        statusEl.textContent = snapshot.statusMessage;
      }

      attachToHost();
    },
    say(message) {
      if (destroyed || !message) return;
      if (lastStatus !== message) {
        lastStatus = message;
        statusEl.textContent = message;
      }
    },
    setScanOpen(open) {
      if (destroyed) return;
      scanExpanded = open;
      scanBtn.setAttribute('aria-expanded', String(scanExpanded));
      scanReadoutEl.hidden = !scanExpanded;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      observer?.disconnect();
      root.remove();
      doc.getElementById(WATER_HOUSE_STYLE_ID)?.remove();
    },
  };
}

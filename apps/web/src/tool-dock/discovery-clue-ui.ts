// DOM & storage helpers for rendering Builder clue rows inside Discovery & Goals and
// the quiet `first-light:next` continuation prompt without bloating `discovery-goals.ts`.
import type { RingSpec } from '@arcward/core';
import type { LoreJourneyClueSummary } from '../lore-decoder/types.ts';
import {
  closeOpenDialog,
  dispatchBusEvent,
  FIRST_LIGHT_NEXT_HOST_CLASS,
  LORE_OPEN_CLUE_EVENT,
} from './discovery-css.ts';

interface ClueRowHandlers {
  readonly win: Window | undefined;
  readonly doc: Document;
  readonly onSetWaypoint: (clue: LoreJourneyClueSummary) => void;
}

export function syncClueRowDom(
  wrap: HTMLElement,
  clue: LoreJourneyClueSummary | null,
  canWaypoint: boolean,
  handlers: ClueRowHandlers,
): void {
  const { doc, win } = handlers;
  const existingRow = wrap.querySelector<HTMLElement>('.aw-tooldock-clue-row');
  if (!clue) {
    existingRow?.remove();
    return;
  }
  const signature = `${clue.ringKey}:${clue.clueId}:${clue.status}:${canWaypoint ? '1' : '0'}`;
  const existingSig = existingRow?.getAttribute?.('data-clue-key') ?? existingRow?.dataset?.clueKey;
  if (existingRow && existingSig === signature) return;

  const row = existingRow ?? doc.createElement('div');
  row.className = 'aw-tooldock-clue-row';
  row.setAttribute?.('data-clue-key', signature);
  if (row.dataset) row.dataset.clueKey = signature;
  if (typeof row.replaceChildren === 'function') row.replaceChildren();
  else row.textContent = '';

  const label = doc.createElement('div');
  label.className = 'aw-tooldock-clue-label';
  label.textContent = `Clue: ${clue.targetLabel} · ~${clue.distanceM} m ${clue.bearing}`;

  const actions = doc.createElement('div');
  actions.className = 'aw-tooldock-clue-actions';

  const reopenBtn = doc.createElement('button');
  reopenBtn.type = 'button';
  reopenBtn.className = 'aw-tooldock-clue-btn';
  reopenBtn.setAttribute('data-clue-action', 'reopen');
  reopenBtn.textContent = 'Reopen clue';
  reopenBtn.addEventListener('click', () => {
    closeOpenDialog(doc);
    dispatchBusEvent(win, doc, LORE_OPEN_CLUE_EVENT, {
      clueId: clue.clueId,
      ringKey: clue.ringKey,
    });
  });
  actions.appendChild(reopenBtn);

  if (canWaypoint) {
    const wpBtn = doc.createElement('button');
    wpBtn.type = 'button';
    wpBtn.className = 'aw-tooldock-clue-btn';
    wpBtn.setAttribute('data-clue-action', 'waypoint');
    wpBtn.textContent = 'Set waypoint';
    wpBtn.addEventListener('click', () => {
      closeOpenDialog(doc);
      handlers.onSetWaypoint(clue);
    });
    actions.appendChild(wpBtn);
  }

  row.append(label, actions);
  if (!existingRow || row.parentNode !== wrap) {
    if (wrap.firstChild && typeof wrap.insertBefore === 'function') {
      wrap.insertBefore(row, wrap.firstChild);
    } else {
      wrap.appendChild(row);
    }
  }
}

export function buildClueNextPromptHost(
  doc: Document,
  clue: LoreJourneyClueSummary,
  canWaypoint: boolean,
  callbacks: {
    readonly onOpenClue: () => void;
    readonly onSetWaypoint: () => void;
    readonly onDismiss: () => void;
  },
): HTMLElement {
  const host = doc.createElement('aside');
  host.className = FIRST_LIGHT_NEXT_HOST_CLASS;
  host.setAttribute('role', 'status');
  host.setAttribute('aria-live', 'polite');

  const label = doc.createElement('span');
  label.textContent = `Clue in mind: ${clue.targetLabel} (~${clue.distanceM} m ${clue.bearing})`;

  const openClueBtn = doc.createElement('button');
  openClueBtn.type = 'button';
  openClueBtn.className = 'aw-fl-next-btn';
  openClueBtn.textContent = 'Open clue';
  openClueBtn.addEventListener('click', callbacks.onOpenClue);

  const children: Node[] = [label, openClueBtn];
  if (canWaypoint) {
    const waypointBtn = doc.createElement('button');
    waypointBtn.type = 'button';
    waypointBtn.className = 'aw-fl-next-btn';
    waypointBtn.textContent = 'Set waypoint';
    waypointBtn.addEventListener('click', callbacks.onSetWaypoint);
    children.push(waypointBtn);
  }

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aw-fl-next-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', 'Dismiss next clue prompt');
  closeBtn.addEventListener('click', callbacks.onDismiss);
  children.push(closeBtn);

  host.append(...children);
  return host;
}

export async function saveClueCustomPin(
  spec: RingSpec,
  clue: LoreJourneyClueSummary,
): Promise<{ readonly pinId: string; readonly changed: boolean }> {
  const pinId = `pin:clue:${clue.targetSiteId}`;
  const storageMod = await import('../waypoints/storage.ts');
  const existing = storageMod.loadCustomWaypoints(spec.name, spec.ringClass);
  const alreadySaved = existing.some(
    (pin) =>
      pin.id === pinId &&
      pin.pos.ts0 === clue.targetPos.ts0 &&
      pin.pos.s === clue.targetPos.s &&
      pin.pos.u === clue.targetPos.u,
  );
  if (alreadySaved) return { pinId, changed: false };
  const nextPin = {
    id: pinId,
    kind: 'pin' as const,
    name: storageMod.sanitizeWaypointLabel(clue.targetLabel, 'Clue site'),
    category: 'pin',
    summary: storageMod.sanitizeWaypointLabel(clue.clueText, 'Builder journey clue'),
    pos: clue.targetPos,
    createdAtMs: Date.now(),
  };
  const updated = storageMod.appendCustomWaypoint(existing, nextPin);
  storageMod.saveCustomWaypoints(spec.name, spec.ringClass, updated);
  return { pinId, changed: true };
}

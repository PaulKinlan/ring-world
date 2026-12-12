// The "Notifications" section under the Upcoming list (task web-ring-alerts, #4907): which
// kinds of event, quiet hours, one button that turns everything off, and the install offer.
// Plain DOM, text only.
import type { UpcomingKind } from '@arcward/sim';
import type { RingAlertsController } from './boot.ts';
import { ALERT_KINDS, KIND_WORDS, MAX_ALERTS_PER_DAY, MAX_PENDING_ALERTS } from './model.ts';

export const RING_ALERTS_STYLE_ID = 'aw-ring-alerts-style';

const CSS = `
.aw-ring-alerts{margin-top:6px;padding-top:4px;border-top:1px solid rgb(148 163 184 / .2)}
.aw-ring-alerts summary{font-weight:500}
.aw-ring-alerts fieldset{border:0;margin:6px 0 0;padding:0;display:grid;gap:4px}
.aw-ring-alerts legend{padding:0;color:#cbd5e1}
.aw-ring-alerts label{display:flex;gap:8px;align-items:center;min-height:28px}
.aw-ring-alerts input[type=time]{font:inherit;color:inherit;background:rgb(30 41 59 / .85);
  border:1px solid rgb(148 163 184 / .4);border-radius:7px;padding:2px 6px;color-scheme:dark}
.aw-ring-alerts input:focus-visible{outline:2px solid #fbbf24;outline-offset:2px}
.aw-ring-alerts .aw-ring-alerts-row{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.aw-ring-alerts .aw-ring-alerts-note{margin:6px 0 0;color:#cbd5e1}
`;

function clockText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function clockMinutes(text: string): number | null {
  const match = /^(\d{2}):(\d{2})/.exec(text);
  if (!match) return null;
  const value = Number(match[1]) * 60 + Number(match[2]);
  return value >= 0 && value < 1440 ? value : null;
}

export interface RingAlertsSection {
  readonly element: HTMLElement;
  update(): void;
}

/**
 * Builds the section. `say` puts a sentence on the Upcoming panel's status line. `kinds` are
 * the kinds the list can show on this ring (no checkbox for what can never come up).
 */
export function mountRingAlertsSection(
  doc: Document,
  alerts: RingAlertsController,
  say: (text: string) => void,
  kinds: readonly UpcomingKind[] = ALERT_KINDS,
): RingAlertsSection {
  if (!doc.getElementById(RING_ALERTS_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = RING_ALERTS_STYLE_ID;
    style.textContent = CSS;
    doc.head.append(style);
  }
  const root = doc.createElement('details');
  root.className = 'aw-ring-alerts';
  const summary = doc.createElement('summary');

  const kindSet = doc.createElement('fieldset');
  const kindLegend = doc.createElement('legend');
  kindLegend.textContent = 'Tell me about';
  kindSet.append(kindLegend);
  const boxes = new Map<UpcomingKind, HTMLInputElement>();
  for (const kind of kinds) {
    const label = doc.createElement('label');
    const box = doc.createElement('input');
    box.type = 'checkbox';
    box.dataset.kind = kind;
    const words = KIND_WORDS[kind];
    label.append(box, doc.createTextNode(words.charAt(0).toUpperCase() + words.slice(1)));
    kindSet.append(label);
    boxes.set(kind, box);
    box.addEventListener('change', () => {
      // A change on a checkbox is a press: the permission prompt may follow from here.
      void alerts.setKind(kind, box.checked).then((text) => {
        if (text) say(text);
        update();
      });
    });
  }

  const quietSet = doc.createElement('fieldset');
  const quietLegend = doc.createElement('legend');
  quietLegend.textContent = 'Quiet hours (your own clock)';
  const from = doc.createElement('input');
  from.type = 'time';
  from.dataset.quiet = 'start';
  const to = doc.createElement('input');
  to.type = 'time';
  to.dataset.quiet = 'end';
  const fromLabel = doc.createElement('label');
  fromLabel.append(doc.createTextNode('From'), from);
  const toLabel = doc.createElement('label');
  toLabel.append(doc.createTextNode('Until'), to);
  quietSet.append(quietLegend, fromLabel, toLabel);
  const onQuiet = (): void => {
    const a = clockMinutes(from.value);
    const b = clockMinutes(to.value);
    if (a !== null && b !== null) alerts.setQuiet(a, b);
  };
  from.addEventListener('change', onQuiet);
  to.addEventListener('change', onQuiet);

  const row = doc.createElement('div');
  row.className = 'aw-ring-alerts-row';
  const off = doc.createElement('button');
  off.type = 'button';
  off.dataset.action = 'alerts-off';
  off.textContent = 'Turn all off';
  off.addEventListener('click', () => {
    void alerts.turnAllOff().then((text) => {
      say(text);
      update();
    });
  });
  const install = doc.createElement('button');
  install.type = 'button';
  install.dataset.action = 'install';
  install.textContent = 'Install Arcward';
  install.addEventListener('click', () => {
    void alerts.install().then((accepted) => {
      if (accepted) say('Installed. Notifications show a badge on its icon.');
      update();
    });
  });
  row.append(off, install);

  const note = doc.createElement('p');
  note.className = 'aw-ring-alerts-note';
  note.textContent = `At most ${MAX_ALERTS_PER_DAY} a day and ${MAX_PENDING_ALERTS} waiting. The server keeps a time and one fixed sentence, never where you are.`;

  root.append(summary, kindSet, quietSet, row, note);

  function update(): void {
    const on = alerts.kinds();
    const pending = alerts.state.scheduled.length;
    summary.textContent =
      on.size === 0 ? 'Notifications (off)' : `Notifications (${pending} waiting)`;
    for (const [kind, box] of boxes) box.checked = on.has(kind);
    if (doc.activeElement !== from) from.value = clockText(alerts.state.quiet[0]);
    if (doc.activeElement !== to) to.value = clockText(alerts.state.quiet[1]);
    off.disabled = !alerts.active;
    install.hidden = !alerts.installOffer;
    // The offer is worth seeing: open the section the first time it shows.
    if (alerts.installOffer && !root.dataset.offered) {
      root.dataset.offered = '';
      root.open = true;
    }
  }
  update();
  return { element: root, update };
}

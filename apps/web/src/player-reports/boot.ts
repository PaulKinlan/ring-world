// Wires the report panel into a running page on /w/<ring> shared worlds (task
// launch-player-reports, #5898). Listens to the events the shared-edits and echo-stones
// features already dispatch, so it adds no work to the frame loop and no network until a
// player actually sends a report. It stores nothing in the browser.
import { ringKey as specRingKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { SHARED_EDITS_DELTA_EVENT, SHARED_EDITS_STATUS_EVENT } from '../shared-edits/types.ts';
import {
  isValidTarget,
  ReportCandidates,
  type ReportTarget,
  ringKeyFromPathname,
  sendReport,
} from './model.ts';
import { mountReportPanel, type ReportPanel } from './panel.ts';

/** `document` event other panels may dispatch to open the report dialog on one thing. */
export const PLAYER_REPORT_OPEN_EVENT = 'arcward:player-report-open';
/** The echo-stones panel event (`@arcward/ui` `ECHO_STONES_EVENT`), named here to keep `ui` out. */
const ECHO_STONES_EVENT = 'arcward:echo-stones';

interface PlayerReportsOptions {
  readonly doc?: Document;
  readonly pathname?: string;
  readonly fetchFn?: typeof fetch;
}

export interface PlayerReportsController {
  readonly panel: ReportPanel | null;
  stop(): void;
}

export function attachPlayerReports(
  app: Pick<App, 'spec'> | null | undefined,
  opts: PlayerReportsOptions = {},
): PlayerReportsController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const pathname = opts.pathname ?? (typeof location !== 'undefined' ? location.pathname : '');
  const ringName = ringKeyFromPathname(pathname);
  // One panel per page, whichever flag asked first.
  if (!doc || !ringName || doc.querySelector('.aw-report-trigger'))
    return { panel: null, stop() {} };
  const fetchFn = opts.fetchFn ?? globalThis.fetch.bind(globalThis);
  const candidates = new ReportCandidates();

  const echoRingKey = (): string | null => {
    try {
      return app?.spec ? specRingKey(app.spec) : null;
    } catch {
      return null;
    }
  };

  const panel = mountReportPanel({
    doc,
    candidates: () => candidates.list(ringName),
    send: (target, reason, note) => sendReport(target, reason, note, fetchFn),
  });

  const onDelta = (ev: Event) => candidates.onSharedEditDelta((ev as CustomEvent).detail);
  const onStatus = (ev: Event) => {
    const d = (ev as CustomEvent<{ authorId?: unknown }>).detail;
    if (d && typeof d.authorId === 'string') candidates.setSelfAuthorId(d.authorId);
  };
  const onEcho = (ev: Event) => candidates.onEchoStones((ev as CustomEvent).detail, echoRingKey());
  const onOpen = (ev: Event) => {
    const t = (ev as CustomEvent<ReportTarget | undefined>).detail;
    panel.open(isValidTarget(t) ? t : undefined);
  };
  doc.addEventListener(SHARED_EDITS_DELTA_EVENT, onDelta);
  doc.addEventListener(SHARED_EDITS_STATUS_EVENT, onStatus);
  doc.addEventListener(ECHO_STONES_EVENT, onEcho);
  doc.addEventListener(PLAYER_REPORT_OPEN_EVENT, onOpen);

  return {
    panel,
    stop() {
      doc.removeEventListener(SHARED_EDITS_DELTA_EVENT, onDelta);
      doc.removeEventListener(SHARED_EDITS_STATUS_EVENT, onStatus);
      doc.removeEventListener(ECHO_STONES_EVENT, onEcho);
      doc.removeEventListener(PLAYER_REPORT_OPEN_EVENT, onOpen);
      panel.destroy();
    },
  };
}

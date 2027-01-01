// Running a command against an open database: everything `pnpm logs` does except I/O.
import type { DatabaseSync } from 'node:sqlite';
import { formatActivityReport, queryLocalActivity } from './activity.ts';
import { formatActivityMarkdown } from './activity-digest.ts';
import { ArgError, type LogsArgs, USAGE } from './args.ts';
import type { FollowLine } from './follow.ts';
import {
  formatErrors,
  formatEvents,
  formatFrames,
  formatReports,
  formatSlow,
  time,
} from './format.ts';
import {
  formatPhoneReport,
  PHONE_EVENT,
  PHONE_SEARCH_LIMIT,
  pickPhoneReport,
} from './phone-report.ts';
import { queryErrors, queryEvents, queryFrames, queryReports, querySlow } from './queries.ts';
import { formatWorldSummary, queryLocalWorlds } from './worlds.ts';

/** Runs one command and returns what to print. */
export function runOnce(db: DatabaseSync, a: LogsArgs): string {
  const f = { automation: a.automation, since: a.since, session: a.session, limit: a.limit };
  switch (a.command) {
    case 'errors': {
      const rows = queryErrors(db, f);
      return a.json ? JSON.stringify(rows) : formatErrors(rows, { rawStack: a.rawStack });
    }
    case 'reports': {
      const rows = queryReports(db, { ...f, type: a.type });
      return a.json ? JSON.stringify(rows) : formatReports(rows);
    }
    case 'events': {
      const rows = queryEvents(db, { ...f, name: a.name });
      return a.json ? JSON.stringify(rows) : formatEvents(rows);
    }
    case 'slow': {
      const r = querySlow(db, { ...f, budget: a.budget });
      return a.json ? JSON.stringify(r) : formatSlow(r);
    }
    case 'frames': {
      const rows = queryFrames(db, {
        ...f,
        budget: a.budget,
        lowBudget: a.lowBudget,
        highBudget: a.highBudget,
      });
      return a.json ? JSON.stringify(rows) : formatFrames(rows, a.budget);
    }
    case 'phone-report': {
      const rows = queryEvents(db, { ...f, limit: PHONE_SEARCH_LIMIT, name: PHONE_EVENT });
      const row = pickPhoneReport(rows, a.run);
      return a.json ? JSON.stringify(row ?? null) : formatPhoneReport(row, a.run);
    }
    case 'worlds': {
      const summary = queryLocalWorlds(db);
      return a.json ? JSON.stringify(summary) : formatWorldSummary(summary);
    }
    case 'activity': {
      const report = queryLocalActivity(db, {
        ring: a.ring,
        author: a.author,
        generator: a.generator,
        habitat: a.habitat,
        since: a.since,
        limit: a.limit,
      });
      if (a.json) return JSON.stringify(report);
      if (a.markdown) return formatActivityMarkdown(report, { joinCmd: a.joinCmd, origin: a.url });
      return formatActivityReport(report, { joinCmd: a.joinCmd, origin: a.url });
    }
    default:
      throw new ArgError(USAGE);
  }
}

/** One line for a followed row, or nothing for spans, histograms and counts. */
export function followLine(l: FollowLine): string | undefined {
  switch (l.table) {
    case 'errors':
      return `${time(l.last_seen as number)}  error x${l.count}  [${l.thread}]  ${l.message}`;
    case 'reports':
      return `${time(l.received_at as number)}  report ${l.type}  ${l.url ?? ''}`;
    case 'events':
      return `${time(l.t as number)}  event [${l.thread}] ${l.name}  ${l.data_json ?? ''}`;
    default:
      return undefined;
  }
}

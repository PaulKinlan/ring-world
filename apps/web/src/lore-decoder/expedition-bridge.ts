// Lifecycle for the three-site Builder expedition (#5985), owned by the journey bridge so the
// decoder boot stays small. Opt-in behind `?flags=lore-expedition` while it is a prototype, and
// lazy even then: nothing is planned until the player studies a Builder inscription, so default
// boot does no new world scan. One incident per region, one reward per incident.
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  FIELD_JOURNAL_ACTION_EVENT,
  type FieldJournalActionDetail,
  type UiJournalBuilderGlyph,
} from '@arcward/ui';
import {
  EXPEDITION_ARRIVAL_M,
  type ExpeditionFamily,
  type ExpeditionPlan,
  type ExpeditionRole,
  type LoreConceptId,
  planExpedition,
  type RingContext,
  type RingHistory,
  readExpeditionSite,
} from '@arcward/worldgen';
import type { App } from '../app.ts';
import { LORE_EXPEDITION_FLAG } from '../flags/lore-expedition.ts';
import { mountLoreClueUi } from './clue-ui.ts';
import {
  beginExpedition,
  type LoreExpeditionRecord,
  recordExpeditionFind,
} from './expedition-progress.ts';
import { journeyDistanceM } from './journey-clue.ts';
import type { LoreProgressRecord } from './store.ts';
import {
  LORE_CLUE_DISCOVERED_EVENT,
  LORE_EXPEDITION_EVENT,
  type LoreExpeditionEventDetail,
  type LoreJourneyClueSummary,
} from './types.ts';

const FAMILY_GLYPH: Readonly<Record<ExpeditionFamily, UiJournalBuilderGlyph>> = {
  'water-loss': 'water',
  'hull-breach': 'danger',
  'light-fault': 'star',
  'quiet-keepers': 'shelter',
};

interface LoreExpeditionBridgeDeps {
  readonly app: App;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly getSpec: () => RingSpec | undefined;
  readonly getCtx: () => RingContext | null;
  readonly getHistory: () => RingHistory | null;
  readonly getCurrentKey: () => string;
  readonly getDecodedSet: () => ReadonlySet<LoreConceptId>;
  readonly getProgress: () => LoreProgressRecord;
  readonly setProgress: (next: LoreProgressRecord) => void;
  readonly persistProgress: () => void;
  readonly learnConcepts: (concepts: readonly LoreConceptId[]) => void;
  readonly isCleanView: () => boolean;
  readonly showWhisper: (text: string) => void;
  readonly hideOtherCards: () => void;
  readonly openDecoderDialog: () => void;
  readonly onOpenJournal?: () => void;
  readonly dispatchDocEvent: (type: string, detail: unknown) => void;
}

interface LoreExpeditionBridge {
  onHydrate(): void;
  /** The player studied a Builder inscription at `pos`: plan this region if nothing is open. */
  needsPlan(): boolean;
  onLoreEngaged(pos: RingPos, prepared?: ReturnType<typeof planExpedition>): void;
  checkArrival(pos: RingPos): void;
  getPlan(): ExpeditionPlan | null;
  hideCard(): void;
  stop(): void;
}

function bearingWord(from: RingPos, to: RingPos, C: number): string {
  const rawFrom = from.ts0 * TILE_BASE_M + from.s;
  const rawTo = to.ts0 * TILE_BASE_M + to.s;
  let ds = (((rawTo - rawFrom) % C) + C) % C;
  if (ds > C * 0.5) ds -= C;
  const du = to.u - from.u;
  if (Math.abs(ds) >= Math.abs(du)) return ds >= 0 ? 'spinward' : 'antispinward';
  return du >= 0 ? 'portward' : 'starboard';
}

function distWords(m: number): string {
  return m >= 1_000
    ? `about ${(m / 1_000).toFixed(1)} km`
    : `about ${Math.max(50, Math.round(m / 20) * 20)} m`;
}

export function createLoreExpeditionBridge(deps: LoreExpeditionBridgeDeps): LoreExpeditionBridge {
  const { app, doc, win } = deps;
  let stopped = false;
  let plan: ExpeditionPlan | null = null;
  let triedIncident = '';

  const card = mountLoreClueUi(
    doc,
    {
      onNoteInJournal: () => {},
      onOpenJournal: () =>
        deps.onOpenJournal
          ? deps.onOpenJournal()
          : deps.dispatchDocEvent('arcward:open-field-journal', undefined),
      onSetWaypoint: () => {},
      onOpenDecoder: () => {
        card.hide();
        deps.openDecoderDialog();
      },
      onDismiss: () => card.hide(),
    },
    'Builder expedition evidence',
  );

  function enabled(): boolean {
    const has = (flags: readonly string[] | undefined): boolean =>
      Array.isArray(flags) && flags.includes(LORE_EXPEDITION_FLAG);
    return has(app.flags) || has(app.address?.flags);
  }

  function emitBus(type: string, detail: unknown): void {
    deps.dispatchDocEvent(type, detail);
    try {
      if (win && typeof CustomEvent === 'function')
        win.dispatchEvent(new CustomEvent(type, { detail }));
    } catch {
      // Isolate listener failures.
    }
  }

  function emitState(rec: LoreExpeditionRecord | null | undefined): void {
    const detail: LoreExpeditionEventDetail = rec
      ? {
          ringKey: deps.getCurrentKey(),
          active: true,
          incidentId: rec.incidentId,
          ...(plan?.incidentId === rec.incidentId ? { title: plan.title } : {}),
          found: [...rec.found],
          resolved: rec.resolved,
        }
      : { ringKey: deps.getCurrentKey(), active: false, found: [], resolved: false };
    emitBus(LORE_EXPEDITION_EVENT, detail);
  }

  /** The plan for the stored record, rebuilt lazily (once) after a reload or ring switch. */
  function currentPlan(): ExpeditionPlan | null {
    const rec = deps.getProgress().expedition;
    if (!rec) return null;
    if (plan?.incidentId === rec.incidentId) return plan;
    if (triedIncident === rec.incidentId) return null;
    triedIncident = rec.incidentId;
    const ctx = deps.getCtx();
    const history = deps.getHistory();
    if (!ctx || !history) return null;
    const r = planExpedition(ctx, history, rec.anchor);
    plan = !r.skipped && r.incidentId === rec.incidentId ? r : null;
    return plan;
  }

  function writeRecord(rec: LoreExpeditionRecord): void {
    deps.setProgress({ ...deps.getProgress(), expedition: rec });
    deps.persistProgress();
  }

  function showReading(p: ExpeditionPlan, role: ExpeditionRole, rec: LoreExpeditionRecord): void {
    if (deps.isCleanView()) return;
    const site = p.sites.find((s) => s.role === role) ?? p.sites[0];
    const reading = readExpeditionSite(p, role, rec.found, deps.getDecodedSet());
    const record = reading.recordText ? ` The record reads: ${reading.recordText}.` : '';
    const summary: LoreJourneyClueSummary = {
      clueId: p.incidentId,
      ringKey: deps.getCurrentKey(),
      anchorSiteId: site.siteId,
      targetSiteId: site.siteId,
      targetKind: site.kind,
      targetLabel: site.label,
      targetPos: site.pos,
      anchorPos: site.pos,
      bearing: '',
      distanceM: 0,
      clueText: `${reading.evidence}${record}`,
      historyFact:
        reading.resolution ?? [...reading.connections, `Lead: ${reading.leadText}`].join(' '),
      returnHref: '',
      status: 'active',
      journalRecorded: true,
    };
    const progressText = rec.resolved ? 'solved' : `evidence ${rec.found.length} of 3`;
    deps.hideOtherCards();
    card.render(summary, false, { eyebrow: `Builder expedition · ${p.title} · ${progressText}` });
    deps.showWhisper(`${site.label}: evidence ${rec.found.length} of 3 · Shift+L`);
  }

  function reward(p: ExpeditionPlan, at: RingPos): void {
    deps.learnConcepts(p.rewardConcepts);
    if (doc) {
      const entry: FieldJournalActionDetail = {
        action: 'log-entry',
        kind: 'landmark',
        tags: ['builder-ruin', 'glyph-sighting'],
        glyph: FAMILY_GLYPH[p.family],
        pinned: true,
      };
      deps.dispatchDocEvent(FIELD_JOURNAL_ACTION_EVENT, entry);
    }
    emitBus(LORE_CLUE_DISCOVERED_EVENT, {
      clueId: p.incidentId,
      targetLabel: `${p.title} (solved)`,
      targetKind: 'expedition',
      ringKey: deps.getCurrentKey(),
      pos: at,
    });
    try {
      obs.event('lore.expedition.resolved', { family: p.family });
    } catch {
      // Telemetry never blocks play.
    }
  }

  return {
    onHydrate() {
      plan = null;
      triedIncident = '';
      card.hide();
    },
    needsPlan() {
      const rec = deps.getProgress().expedition;
      return enabled() && (!rec || rec.resolved);
    },
    onLoreEngaged(pos, prepared) {
      if (stopped || !enabled()) return;
      const rec = deps.getProgress().expedition;
      if (rec && !rec.resolved) {
        currentPlan();
        return;
      }
      const ctx = deps.getCtx();
      const history = deps.getHistory();
      const spec = deps.getSpec();
      if (!ctx || !history || !spec) return;
      const r = prepared ?? planExpedition(ctx, history, pos);
      if (r.skipped || rec?.incidentId === r.incidentId) return;
      const next = beginExpedition(rec, r, pos);
      plan = r;
      triedIncident = r.incidentId;
      writeRecord(next);
      emitState(next);
      if (next.resolved || deps.isCleanView()) return;
      let nearest = r.sites[0];
      let nearestM = Number.POSITIVE_INFINITY;
      for (const s of r.sites) {
        const d = journeyDistanceM(pos, s.pos, spec.circumferenceM);
        if (d < nearestM) {
          nearest = s;
          nearestM = d;
        }
      }
      if (nearestM > EXPEDITION_ARRIVAL_M) {
        deps.showWhisper(
          `Builder traces: a ${nearest.label} ${distWords(nearestM)} ${bearingWord(pos, nearest.pos, spec.circumferenceM)} may hold more of this story`,
        );
      }
    },
    checkArrival(pos) {
      if (stopped || !enabled()) return;
      const spec = deps.getSpec();
      const rec = deps.getProgress().expedition;
      if (!spec || !rec || rec.resolved) return;
      const p = currentPlan();
      if (!p) return;
      for (const site of p.sites) {
        if (rec.found.includes(site.role)) continue;
        if (journeyDistanceM(pos, site.pos, spec.circumferenceM) > EXPEDITION_ARRIVAL_M) continue;
        const out = recordExpeditionFind(rec, site.role);
        if (!out.added) return;
        if (out.resolvedNow) reward(p, site.pos);
        writeRecord(out.record);
        emitState(out.record);
        showReading(p, site.role, out.record);
        try {
          obs.event('lore.expedition.found', { role: site.role, found: out.record.found.length });
        } catch {
          // Telemetry never blocks play.
        }
        return;
      }
    },
    getPlan: () => currentPlan(),
    hideCard: () => card.hide(),
    stop() {
      if (stopped) return;
      stopped = true;
      plan = null;
      card.remove();
    },
  };
}

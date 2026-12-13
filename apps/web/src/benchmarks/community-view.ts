// Live anonymized community GPU-tier summary view with strict k >= 5 fallback (#5629).

import { decodeCommunityBenchmarksSummary } from './decoders.ts';
import { clearChildren, el, statusBadge } from './dom.ts';
import type { CommunityBenchmarksSummary, CommunityWindow } from './types.ts';

export type CommunityFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface CommunitySectionOptions {
  readonly fetchImpl?: CommunityFetchFn;
  readonly timeoutMs?: number;
}

export interface CommunitySectionHandle {
  reload(win?: CommunityWindow): Promise<void>;
  destroy(): void;
}

function renderFallbackCard(
  doc: Document,
  body: HTMLElement,
  message: string,
  suppressedBuckets: number | null,
): void {
  clearChildren(body);
  const card = el(doc, 'div', 'aw-bench-fallback');
  card.append(
    el(doc, 'p', undefined, message),
    el(
      doc,
      'p',
      'aw-bench-sub-meta',
      suppressedBuckets !== null && suppressedBuckets > 0
        ? `${suppressedBuckets} hardware buckets are currently below the k >= 5 device anonymity threshold and remain suppressed. Static verified Apple Metal 3 and package benchmarks above are unaffected.`
        : 'Privacy guard: buckets appear only once at least k >= 5 independent devices report telemetry (zero user IDs, session keys, IP addresses, or ring links).',
    ),
  );
  body.append(card);
}

function renderCommunityTables(
  doc: Document,
  body: HTMLElement,
  summary: CommunityBenchmarksSummary,
): void {
  clearChildren(body);
  if (summary.communityTiers.length === 0 && summary.rumGpuTiers.length === 0) {
    renderFallbackCard(
      doc,
      body,
      `No device tier has reached k >= ${summary.minK} anonymous runs in the past ${summary.windowDays} days yet.`,
      summary.suppressedBuckets,
    );
    return;
  }

  const meta = el(
    doc,
    'p',
    'aw-bench-status',
    `Window: ${summary.windowDays}d · k >= ${summary.minK} minimum devices · ${summary.suppressedBuckets} sub-threshold buckets hidden · source ${summary.source}`,
  );
  body.append(meta);

  if (summary.communityTiers.length > 0) {
    const wrap = el(doc, 'div', 'aw-bench-table-wrap');
    const table = el(doc, 'table', 'aw-bench-table');
    const thead = el(doc, 'thead');
    const hr = el(doc, 'tr');
    for (const h of [
      'GPU Vendor',
      'Device Class',
      'Quality',
      'Runs',
      'FPS p50',
      'Frame p50 / p95',
      '>20 ms %',
      'Cold Boot p50',
    ]) {
      const th = el(doc, 'th', undefined, h);
      th.scope = 'col';
      hr.append(th);
    }
    thead.append(hr);
    const tbody = el(doc, 'tbody');
    for (const row of summary.communityTiers) {
      const tr = el(doc, 'tr');
      tr.append(
        el(doc, 'td', undefined, row.gpuVendor),
        el(doc, 'td', undefined, row.deviceClass),
        el(doc, 'td', undefined, row.quality),
        el(doc, 'td', 'aw-bench-num', String(row.runs)),
        el(doc, 'td', 'aw-bench-num', row.fpsP50.toFixed(1)),
        el(
          doc,
          'td',
          'aw-bench-num',
          `${row.frameP50Ms.toFixed(1)} / ${row.frameP95Ms.toFixed(1)} ms`,
        ),
        el(doc, 'td', 'aw-bench-num', `${(row.over20Ratio * 100).toFixed(1)}%`),
        el(
          doc,
          'td',
          'aw-bench-num',
          row.coldBootP50Ms !== null ? `${Math.round(row.coldBootP50Ms)} ms` : '—',
        ),
      );
      tbody.append(tr);
    }
    table.append(thead, tbody);
    wrap.append(table);
    body.append(wrap);
  }

  if (summary.rumGpuTiers.length > 0) {
    const rumHead = el(doc, 'h3', 'aw-bench-subhead', 'Coarse GPU-Vendor Interval Summary');
    const wrap = el(doc, 'div', 'aw-bench-table-wrap');
    const table = el(doc, 'table', 'aw-bench-table');
    const thead = el(doc, 'thead');
    const hr = el(doc, 'tr');
    for (const h of ['GPU Vendor', 'Windows', 'Samples', 'FPS p50', 'Frame p50 / p95']) {
      const th = el(doc, 'th', undefined, h);
      th.scope = 'col';
      hr.append(th);
    }
    thead.append(hr);
    const tbody = el(doc, 'tbody');
    for (const row of summary.rumGpuTiers) {
      const tr = el(doc, 'tr');
      tr.append(
        el(doc, 'td', undefined, row.gpuVendor),
        el(doc, 'td', 'aw-bench-num', String(row.windows)),
        el(doc, 'td', 'aw-bench-num', row.samples.toLocaleString('en-US')),
        el(doc, 'td', 'aw-bench-num', row.fpsP50.toFixed(1)),
        el(
          doc,
          'td',
          'aw-bench-num',
          `${row.frameP50Ms.toFixed(1)} / ${row.frameP95Ms.toFixed(1)} ms`,
        ),
      );
      tbody.append(tr);
    }
    table.append(thead, tbody);
    wrap.append(table);
    body.append(rumHead, wrap);
  }
}

/** Mounts the live community GPU-tier section and returns reload/destroy controls. */
export function mountCommunitySection(
  doc: Document,
  container: HTMLElement,
  options: CommunitySectionOptions = {},
): CommunitySectionHandle {
  clearChildren(container);
  const fetchFn: CommunityFetchFn = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 5000;
  let currentWindow: CommunityWindow = '30d';
  let activeAbort: AbortController | null = null;
  let disposed = false;

  const head = el(doc, 'div', 'aw-bench-sec-head');
  const titleWrap = el(doc, 'div');
  const titleRow = el(doc, 'div', 'aw-bench-title-row');
  titleRow.append(
    el(doc, 'h2', undefined, 'Live Community GPU-Tier Summary'),
    statusBadge(doc, 'info', 'k >= 5 anonymized'),
  );
  titleWrap.append(
    titleRow,
    el(
      doc,
      'p',
      'aw-bench-lead',
      'Coarse public aggregates from consenting /bench/phone/ runs and RUM intervals. No device IDs, IPs, or world addresses are ever collected or returned.',
    ),
  );

  const winGroup = el(doc, 'div', 'aw-bench-radiogroup');
  winGroup.setAttribute('role', 'radiogroup');
  winGroup.setAttribute('aria-label', 'Community summary window');
  const winBtns: HTMLButtonElement[] = [];
  const updateButtons = (w: CommunityWindow) => {
    for (const b of winBtns) {
      b.setAttribute('aria-checked', b.dataset.window === w ? 'true' : 'false');
    }
  };
  for (const w of ['7d', '30d', '90d'] as const) {
    const b = el(doc, 'button', 'aw-bench-choice', w);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.dataset.awKind = 'choice';
    b.dataset.window = w;
    b.setAttribute('aria-checked', w === currentWindow ? 'true' : 'false');
    b.addEventListener('click', () => {
      void reload(w);
    });
    winBtns.push(b);
    winGroup.append(b);
  }

  head.append(titleWrap, winGroup);

  const body = el(doc, 'div');
  body.setAttribute('aria-live', 'polite');
  renderFallbackCard(doc, body, 'Loading community hardware aggregates…', null);
  container.append(head, body);

  const reload = async (win: CommunityWindow = currentWindow): Promise<void> => {
    if (disposed) return;
    currentWindow = win;
    updateButtons(win);
    activeAbort?.abort();
    const controller = new AbortController();
    activeAbort = controller;
    const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await fetchFn(`/_/benchmarks/summary?window=${win}`, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
      if (disposed || activeAbort !== controller) return;
      if (!resp.ok) {
        renderFallbackCard(
          doc,
          body,
          `Live community summary unavailable (HTTP ${resp.status}). Static verified benchmarks above remain complete.`,
          null,
        );
        return;
      }
      const raw: unknown = await resp.json();
      if (disposed || activeAbort !== controller) return;
      const decoded = decodeCommunityBenchmarksSummary(raw);
      if (!decoded) {
        renderFallbackCard(
          doc,
          body,
          'Live community summary returned an unrecognized schema and was safely ignored.',
          null,
        );
        return;
      }
      renderCommunityTables(doc, body, decoded);
    } catch {
      if (disposed || activeAbort !== controller) return;
      renderFallbackCard(
        doc,
        body,
        'Offline or unable to reach /_/benchmarks/summary. Showing verified static benchmarks only.',
        null,
      );
    } finally {
      globalThis.clearTimeout(timer);
      if (activeAbort === controller) activeAbort = null;
    }
  };

  void reload(currentWindow);

  return {
    reload,
    destroy() {
      disposed = true;
      activeAbort?.abort();
      activeAbort = null;
      clearChildren(container);
    },
  };
}

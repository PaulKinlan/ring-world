// Live anonymized community GPU-tier summary view (`GET /_/benchmarks/summary`) for `/benchmarks`.
// Enforces AbortController timeout, strict k>=5 decoding, and calm static-only fallback states.
// Safe DOM only (`createElement` / `textContent`), zero `innerHTML`.
import { decodeCommunityBenchmarksSummary } from './decoders.ts';
import { createRadioGroup, el, statusBadge } from './dom.ts';
import { type CommunityBenchmarksSummary, type CommunityWindow, formatMs } from './types.ts';

export const COMMUNITY_SUMMARY_BASE_URL = '/_/benchmarks/summary';
export const DEFAULT_COMMUNITY_TIMEOUT_MS = 5_000;

interface CommunityViewOptions {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly summaryBaseUrl?: string;
}

export interface CommunityViewHandle {
  readonly reload: (windowKey?: CommunityWindow) => Promise<void>;
  readonly dispose: () => void;
}

function renderFallbackCard(title: string, detail: string, onRetry: () => void): HTMLDivElement {
  const retryBtn = el('button', {
    className: 'bench-button',
    text: 'Retry live summary',
    attrs: { type: 'button', 'data-community-retry': 'true' },
  });
  retryBtn.addEventListener('click', onRetry);

  const ctaLink = el('a', {
    className: 'bench-nav-link',
    text: 'Run benchmark on your device',
    attrs: { href: '/bench/phone/' },
  });

  return el(
    'div',
    { className: 'bench-callout', attrs: { role: 'status', 'data-community-fallback': 'true' } },
    [
      el('strong', { text: title }),
      el('span', { text: detail }),
      el('div', { className: 'bench-stack' }, [retryBtn, ctaLink]),
    ],
  );
}

function renderCommunityTables(summary: CommunityBenchmarksSummary): DocumentFragment {
  const frag = document.createDocumentFragment();

  const headerStrip = el('div', { className: 'bench-fleet-strip' }, [
    statusBadge('pass', `k ≥ ${summary.minK} anonymity enforced`),
    el('span', { text: `Window: last ${summary.windowDays} days` }),
    el('span', { text: `Source: ${summary.source}` }),
    el('span', { text: `Updated: ${summary.generatedAt.slice(0, 16).replace('T', ' ')} UTC` }),
    ...(summary.suppressedBuckets > 0
      ? [
          statusBadge(
            'unknown',
            `${summary.suppressedBuckets} bucket${summary.suppressedBuckets === 1 ? '' : 's'} suppressed (< ${summary.minK} runs)`,
          ),
        ]
      : []),
  ]);
  frag.append(headerStrip);

  if (summary.communityTiers.length > 0) {
    const wrap = el('div', {
      className: 'bench-table-wrap',
      attrs: { tabindex: '0', role: 'region', 'aria-label': 'Community device benchmark tiers' },
    });
    const table = el('table', { className: 'bench-table' });
    table.append(
      el('thead', undefined, [
        el('tr', undefined, [
          el('th', { text: 'GPU Vendor', attrs: { scope: 'col' } }),
          el('th', { text: 'Device Class', attrs: { scope: 'col' } }),
          el('th', { text: 'Quality', attrs: { scope: 'col' } }),
          el('th', { text: 'Runs', className: 'bench-num', attrs: { scope: 'col' } }),
          el('th', { text: 'FPS p50', className: 'bench-num', attrs: { scope: 'col' } }),
          el('th', { text: 'Frame p50 / p95', className: 'bench-num', attrs: { scope: 'col' } }),
          el('th', { text: '>20 ms %', className: 'bench-num', attrs: { scope: 'col' } }),
          el('th', { text: 'Cold Boot p50', className: 'bench-num', attrs: { scope: 'col' } }),
        ]),
      ]),
    );
    const tbody = el('tbody');
    for (const row of summary.communityTiers) {
      tbody.append(
        el('tr', undefined, [
          el('td', { text: row.gpuVendor }),
          el('td', { text: row.deviceClass }),
          el('td', { text: row.quality }),
          el('td', { text: String(row.runs), className: 'bench-num' }),
          el('td', { text: `${row.fpsP50.toFixed(1)} fps`, className: 'bench-num' }),
          el('td', {
            text: `${formatMs(row.frameP50Ms)} / ${formatMs(row.frameP95Ms)}`,
            className: 'bench-num',
          }),
          el('td', { text: `${(row.over20Ratio * 100).toFixed(1)}%`, className: 'bench-num' }),
          el('td', {
            text: row.coldBootP50Ms !== null ? formatMs(row.coldBootP50Ms) : '—',
            className: 'bench-num',
          }),
        ]),
      );
    }
    table.append(tbody);
    wrap.append(table);
    frag.append(wrap);
  }

  if (summary.rumGpuTiers.length > 0) {
    frag.append(
      el('p', {
        className: 'bench-subtext',
        text: 'Coarse real-user session histograms (grouped strictly by canonical GPU vendor):',
      }),
    );
    const rumWrap = el('div', {
      className: 'bench-table-wrap',
      attrs: { tabindex: '0', role: 'region', 'aria-label': 'Real-user GPU histogram summary' },
    });
    const rumTable = el('table', { className: 'bench-table' });
    rumTable.append(
      el('thead', undefined, [
        el('tr', undefined, [
          el('th', { text: 'GPU Vendor', attrs: { scope: 'col' } }),
          el('th', { text: 'Windows', className: 'bench-num', attrs: { scope: 'col' } }),
          el('th', { text: 'Samples', className: 'bench-num', attrs: { scope: 'col' } }),
          el('th', { text: 'FPS p50', className: 'bench-num', attrs: { scope: 'col' } }),
          el('th', { text: 'Frame p50 / p95', className: 'bench-num', attrs: { scope: 'col' } }),
        ]),
      ]),
    );
    const rumBody = el('tbody');
    for (const row of summary.rumGpuTiers) {
      rumBody.append(
        el('tr', undefined, [
          el('td', { text: row.gpuVendor }),
          el('td', { text: row.windows.toLocaleString('en-US'), className: 'bench-num' }),
          el('td', { text: row.samples.toLocaleString('en-US'), className: 'bench-num' }),
          el('td', { text: `${row.fpsP50.toFixed(1)} fps`, className: 'bench-num' }),
          el('td', {
            text: `${formatMs(row.frameP50Ms)} / ${formatMs(row.frameP95Ms)}`,
            className: 'bench-num',
          }),
        ]),
      );
    }
    rumTable.append(rumBody);
    rumWrap.append(rumTable);
    frag.append(rumWrap);
  }

  return frag;
}

/**
 * Mounts Section 5: Live Community GPU-Tier Summary (`k >= 5` anonymized) with window switcher
 * (`7d` / `30d` / `90d`), `AbortController` timeout, and static-only fallback states.
 */
export function mountCommunitySection(
  container: HTMLElement,
  options: CommunityViewOptions = {},
): CommunityViewHandle {
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = options.timeoutMs ?? DEFAULT_COMMUNITY_TIMEOUT_MS;
  const baseUrl = options.summaryBaseUrl ?? COMMUNITY_SUMMARY_BASE_URL;

  let currentWindow: CommunityWindow = '30d';
  let activeController: AbortController | null = null;
  let disposed = false;

  container.replaceChildren();

  const controls = el('div', { className: 'bench-controls' });
  controls.append(el('span', { className: 'bench-control-label', text: 'Time window:' }));
  controls.append(
    createRadioGroup<CommunityWindow>({
      ariaLabel: 'Select community benchmark aggregation window',
      selected: currentWindow,
      choices: [
        { value: '7d', label: '7 days' },
        { value: '30d', label: '30 days' },
        { value: '90d', label: '90 days' },
      ],
      onChange: (w) => {
        currentWindow = w;
        void load(w);
      },
    }),
  );
  controls.append(statusBadge('pass', 'k ≥ 5 privacy threshold'));

  const bodyHost = el('div', { attrs: { 'data-community-body': 'true' } });
  container.append(controls, bodyHost);

  const load = async (windowKey: CommunityWindow = currentWindow): Promise<void> => {
    if (disposed) return;
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;

    bodyHost.setAttribute('aria-busy', 'true');
    bodyHost.replaceChildren(
      el('div', {
        className: 'bench-callout',
        text: `Loading anonymized ${windowKey} community tiers…`,
        attrs: { role: 'status' },
      }),
    );

    const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(`${baseUrl}?window=${encodeURIComponent(windowKey)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });

      if (disposed || activeController !== controller) return;

      if (!res.ok) {
        const reason =
          res.status === 429
            ? 'Live community summary is briefly rate-limited (HTTP 429). Verified repository benchmarks above remain fully available.'
            : `Live community summary is currently unavailable (HTTP ${res.status}). Verified repository benchmarks above remain fully available.`;
        bodyHost.replaceChildren(
          renderFallbackCard('Static-only mode (live summary unavailable)', reason, () => {
            void load(windowKey);
          }),
        );
        return;
      }

      const raw: unknown = await res.json();
      if (disposed || activeController !== controller) return;

      const summary = decodeCommunityBenchmarksSummary(raw);
      if (summary === null) {
        bodyHost.replaceChildren(
          renderFallbackCard(
            'Static-only mode (unexpected summary format)',
            'The live summary response did not match the k ≥ 5 public schema. Verified repository benchmarks above remain unaffected.',
            () => {
              void load(windowKey);
            },
          ),
        );
        return;
      }

      if (summary.communityTiers.length === 0 && summary.rumGpuTiers.length === 0) {
        const suppressedNote =
          summary.suppressedBuckets > 0
            ? ` ${summary.suppressedBuckets} small bucket${summary.suppressedBuckets === 1 ? ' is' : 's are'} currently suppressed to protect individual device privacy.`
            : '';
        bodyHost.replaceChildren(
          renderFallbackCard(
            `No community hardware tier has reached k ≥ ${summary.minK} anonymous runs in the last ${summary.windowDays} days yet`,
            `Arcward suppresses every bucket with fewer than ${summary.minK} runs.${suppressedNote} Run the short device benchmark to help populate your GPU tier anonymously.`,
            () => {
              void load(windowKey);
            },
          ),
        );
        return;
      }

      bodyHost.replaceChildren(renderCommunityTables(summary));
    } catch {
      if (disposed || activeController !== controller) return;
      bodyHost.replaceChildren(
        renderFallbackCard(
          'Static-only mode (offline or timed out)',
          'Could not reach /_/benchmarks/summary. All verified Apple Metal 3, JS/TS vs. WASM, and cold-boot benchmarks above work offline.',
          () => {
            void load(windowKey);
          },
        ),
      );
    } finally {
      globalThis.clearTimeout(timer);
      if (!disposed && activeController === controller) {
        bodyHost.removeAttribute('aria-busy');
      }
    }
  };

  void load(currentWindow);

  return {
    reload: load,
    dispose: () => {
      disposed = true;
      activeController?.abort();
      activeController = null;
    },
  };
}

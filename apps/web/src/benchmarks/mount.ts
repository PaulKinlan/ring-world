// Main mount orchestrator for the standalone public `/benchmarks` page (Design 69 §3.5, #5629).
// Fetches `/benchmarks/data.json` + `/_/benchmarks/summary` and renders all 5 sections with
// strict zero-innerHTML DOM construction and graceful offline/fallback handling.
import { renderColdBootSection } from './cold-boot-view.ts';
import {
  COMMUNITY_SUMMARY_BASE_URL,
  type CommunityViewHandle,
  mountCommunitySection,
} from './community-view.ts';
import { decodePublicBenchmarksSnapshot } from './decoders.ts';
import { el, statusBadge } from './dom.ts';
import { renderGpuSection } from './gpu-view.ts';
import { renderSubsystemsSection } from './subsystems-view.ts';
import { formatBytes, formatMs, type PublicBenchmarksSnapshot } from './types.ts';

export const BENCHMARKS_SNAPSHOT_URL = '/benchmarks/data.json';

interface MountBenchmarksOptions {
  readonly fetchImpl?: typeof fetch;
  readonly snapshotUrl?: string;
  readonly summaryBaseUrl?: string;
  readonly communityTimeoutMs?: number;
}

export interface BenchmarksController {
  readonly reloadSnapshot: () => Promise<void>;
  readonly dispose: () => void;
}

function renderKpiSection(container: HTMLElement, snap: PublicBenchmarksSnapshot): void {
  container.replaceChildren();
  const grid = el('div', { className: 'bench-kpis' });

  // KPI 1: Verified Metal 3 Frame p50/p95
  const latestGpu = snap.gpuLedger[0];
  const frameBudget = snap.hardwareBudgets.frameBudgetMs;
  const gpuStatus = latestGpu ? (latestGpu.frameP95Ms <= frameBudget ? 'pass' : 'over') : 'unknown';
  grid.append(
    el('div', { className: 'bench-kpi' }, [
      el('span', { className: 'bench-kpi-label', text: 'Verified Metal 3 Frame' }),
      el('span', {
        className: 'bench-kpi-value',
        text: latestGpu
          ? `${formatMs(latestGpu.frameP50Ms)} / ${formatMs(latestGpu.frameP95Ms)}`
          : 'No runs',
      }),
      el('div', { className: 'bench-stack' }, [
        statusBadge(
          gpuStatus,
          latestGpu ? `p50 / p95 vs ${formatMs(frameBudget)}` : 'Awaiting capture',
        ),
      ]),
      el('span', {
        className: 'bench-kpi-detail',
        text: latestGpu
          ? `${latestGpu.adapter} · ${latestGpu.scene} (${latestGpu.quality})`
          : 'Software adapters excluded',
      }),
    ]),
  );

  // KPI 2: Bare / Cold-Boot Gzip
  const latestBoot = snap.coldBootTimeline.points[snap.coldBootTimeline.points.length - 1];
  const initCap = snap.coldBootTimeline.budgets.initialHtmlAndPreloadGz;
  const bootStatus = latestBoot
    ? latestBoot.initialHtmlAndPreloadGz <= initCap
      ? 'pass'
      : 'over'
    : 'unknown';
  grid.append(
    el('div', { className: 'bench-kpi' }, [
      el('span', { className: 'bench-kpi-label', text: 'Bare / Cold-Boot Gzip' }),
      el('span', {
        className: 'bench-kpi-value',
        text: latestBoot ? formatBytes(latestBoot.initialHtmlAndPreloadGz) : '—',
      }),
      el('div', { className: 'bench-stack' }, [
        statusBadge(bootStatus, `Cap ${formatBytes(initCap)} · +0 B from /benchmarks`),
      ]),
      el('span', {
        className: 'bench-kpi-detail',
        text: latestBoot
          ? `onboarding-boot ${formatBytes(latestBoot.onboardingBootGz)} / ${formatBytes(snap.coldBootTimeline.budgets.onboardingBootGz)}`
          : 'Ratchet active',
      }),
    ]),
  );

  // KPI 3: WASM Fleet & Linear Memory
  const fleet = snap.wasmFleetSummary;
  grid.append(
    el('div', { className: 'bench-kpi' }, [
      el('span', { className: 'bench-kpi-label', text: 'WASM Fleet & Linear Mem' }),
      el('span', {
        className: 'bench-kpi-value',
        text: `${fleet.totalModules} mods · ${fleet.singleInstanceLinearMiB.toFixed(2)} MiB`,
      }),
      el('div', { className: 'bench-stack' }, [
        statusBadge(
          fleet.unboundedMemoryModules > 0 ? 'warn' : 'pass',
          `${fleet.unboundedMemoryModules} unbounded memories`,
        ),
      ]),
      el('span', {
        className: 'bench-kpi-detail',
        text: `${formatBytes(fleet.rawBytes)} raw (${formatBytes(fleet.gzipSumBytes)} gz) · ${fleet.totalInitialPages} pages`,
      }),
    ]),
  );

  // KPI 4: Honest CI .bench.* Coverage
  const cov = snap.coverage;
  grid.append(
    el('div', { className: 'bench-kpi' }, [
      el('span', { className: 'bench-kpi-label', text: 'CI .bench.* Coverage' }),
      el('span', {
        className: 'bench-kpi-value',
        text: `${cov.benchmarkedPackages} / ${cov.totalPackages} pkgs`,
      }),
      el('div', { className: 'bench-stack' }, [
        statusBadge(cov.pct >= 80 ? 'pass' : 'warn', `${cov.pct.toFixed(1)}% automated`),
      ]),
      el('span', {
        className: 'bench-kpi-detail',
        text: `${snap.subsystems.filter((s) => s.runtimeMode === 'pure-ts').length} pure JS/TS · ${snap.subsystems.filter((s) => s.runtimeMode !== 'pure-ts').length} WASM/GPU subsystems`,
      }),
    ]),
  );

  container.append(grid);
}

function renderSnapshotError(
  targets: readonly HTMLElement[],
  message: string,
  onRetry: () => void,
): void {
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    if (!target) continue;
    const box = el(
      'div',
      {
        className: 'bench-callout',
        attrs: { role: 'status', 'data-snapshot-error': 'true' },
      },
      [
        el('strong', { text: 'Verified repository snapshot unavailable' }),
        el('span', { text: message }),
      ],
    );
    if (i === 0) {
      const btn = el('button', {
        className: 'bench-button',
        text: 'Retry snapshot',
        attrs: { type: 'button', 'data-snapshot-retry': 'true' },
      });
      btn.addEventListener('click', onRetry);
      box.append(btn);
    }
    target.replaceChildren(box);
  }
}

/**
 * Mounts all 5 interactive benchmark sections into `root` (a `Document` or container matching
 * `apps/web/benchmarks/index.html` slot IDs).
 */
export async function mountBenchmarksPage(
  root: Document | HTMLElement,
  options: MountBenchmarksOptions = {},
): Promise<BenchmarksController> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const snapshotUrl = options.snapshotUrl ?? BENCHMARKS_SNAPSHOT_URL;
  const summaryBaseUrl = options.summaryBaseUrl ?? COMMUNITY_SUMMARY_BASE_URL;

  const byId = (id: string): HTMLElement | null =>
    root instanceof Document ? root.getElementById(id) : root.querySelector<HTMLElement>(`#${id}`);

  const metaEl = byId('bench-meta');
  const kpisEl = byId('bench-kpis-body');
  const gpuEl = byId('bench-gpu-body');
  const subsystemsEl = byId('bench-subsystems-body');
  const coldBootEl = byId('bench-cold-boot-body');
  const communityEl = byId('bench-community-body');

  let disposed = false;
  let snapController: AbortController | null = null;
  let communityHandle: CommunityViewHandle | null = null;

  if (communityEl) {
    communityHandle = mountCommunitySection(communityEl, {
      fetchImpl: fetchFn,
      summaryBaseUrl,
      ...(options.communityTimeoutMs !== undefined
        ? { timeoutMs: options.communityTimeoutMs }
        : {}),
    });
  }

  const staticTargets = [kpisEl, gpuEl, subsystemsEl, coldBootEl].filter(
    (node): node is HTMLElement => node !== null,
  );

  const loadSnapshot = async (): Promise<void> => {
    if (disposed) return;
    snapController?.abort();
    const controller = new AbortController();
    snapController = controller;

    if (metaEl) metaEl.textContent = 'Loading verified snapshot…';

    try {
      const res = await fetchFn(snapshotUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (disposed || snapController !== controller) return;

      if (!res.ok) {
        if (metaEl) metaEl.textContent = `Snapshot unavailable (HTTP ${res.status})`;
        renderSnapshotError(
          staticTargets,
          `Could not load ${snapshotUrl} (HTTP ${res.status}). You can still run the live device benchmark at /bench/phone/.`,
          () => {
            void loadSnapshot();
          },
        );
        return;
      }

      const raw: unknown = await res.json();
      if (disposed || snapController !== controller) return;

      const snapshot = decodePublicBenchmarksSnapshot(raw);
      if (snapshot === null) {
        if (metaEl) metaEl.textContent = 'Snapshot schema mismatch';
        renderSnapshotError(
          staticTargets,
          `The payload returned by ${snapshotUrl} did not match the v1 PublicBenchmarksSnapshot schema.`,
          () => {
            void loadSnapshot();
          },
        );
        return;
      }

      if (metaEl) {
        metaEl.textContent = `Verified snapshot ${snapshot.commit.slice(0, 9)} · ${snapshot.generatedAt.slice(0, 10)}`;
      }
      if (kpisEl) renderKpiSection(kpisEl, snapshot);
      if (gpuEl) renderGpuSection(gpuEl, snapshot.gpuLedger, snapshot.hardwareBudgets);
      if (subsystemsEl) {
        renderSubsystemsSection(
          subsystemsEl,
          snapshot.subsystems,
          snapshot.coverage,
          snapshot.wasmFleetSummary,
        );
      }
      if (coldBootEl) renderColdBootSection(coldBootEl, snapshot.coldBootTimeline);
    } catch {
      if (disposed || snapController !== controller) return;
      if (metaEl) metaEl.textContent = 'Snapshot offline';
      renderSnapshotError(
        staticTargets,
        `Network error while loading ${snapshotUrl}. Retry when back online.`,
        () => {
          void loadSnapshot();
        },
      );
    }
  };

  await loadSnapshot();

  return {
    reloadSnapshot: loadSnapshot,
    dispose: () => {
      disposed = true;
      snapController?.abort();
      snapController = null;
      communityHandle?.dispose();
      communityHandle = null;
    },
  };
}

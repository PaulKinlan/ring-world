// The phone report's screens: a start button, a running line, and the result, large
// enough to read on a phone held at arm's length.
import { honestFps, type PhoneReport, SLOW_FRAME_MS } from './summary.ts';
import { serializePhonePerfRun } from './upload.ts';

const STYLE = `
.phone-panel { position: fixed; inset: 0; display: grid; place-items: center; z-index: 2147483000;
  font: 18px/1.4 system-ui, sans-serif; color: #fff; pointer-events: none; }
.phone-card { pointer-events: auto; background: #101418ee; border-radius: 14px;
  padding: 1.2rem 1.4rem; max-width: min(34rem, 92vw); max-height: 92vh; overflow: auto; }
.phone-card h1 { font-size: 1.3rem; margin: 0 0 0.6rem; }
.phone-card p { margin: 0.4rem 0; }
.phone-card button { font: inherit; font-size: 1.2rem; padding: 0.8rem 1.6rem; margin-top: 0.8rem;
  min-width: 44px; min-height: 44px; border: 0; border-radius: 10px; background: #f2b33d; color: #111; }
.phone-card table { border-collapse: collapse; width: 100%; }
.phone-card th { text-align: left; font-weight: 500; color: #aab; padding: 0.2rem 0.8rem 0.2rem 0;
  vertical-align: top; white-space: nowrap; }
.phone-card td { padding: 0.2rem 0; font-variant-numeric: tabular-nums; word-break: break-word; }
.phone-big { font-size: 2rem; font-weight: 700; }
.phone-run-row { display: flex; align-items: center; flex-wrap: wrap; gap: 0.75rem; margin: 0.25rem 0 0.6rem; }
.phone-run { font-size: 1.6rem; font-weight: 700; letter-spacing: 0.1em; margin: 0; }
.phone-actions { display: flex; flex-wrap: wrap; gap: 0.6rem; margin: 0.6rem 0; }
.phone-card button.phone-copy { margin-top: 0; font-size: 1rem; padding: 0.5rem 0.95rem;
  min-width: 44px; min-height: 44px; background: #27313d; color: #fff; border: 1px solid #4c5d73; cursor: pointer; }
.phone-upload-badge { display: inline-block; font-size: 0.9rem; padding: 0.25rem 0.65rem;
  border-radius: 6px; background: #1c2631; color: #cfe2ff; margin: 0.3rem 0; }
.phone-status { position: fixed; left: 50%; bottom: 1rem; transform: translateX(-50%); z-index: 2147483000;
  background: #101418cc; color: #fff; font: 16px system-ui, sans-serif; padding: 0.5rem 1rem;
  border-radius: 8px; }
`;

export interface PhoneViewOptions {
  /** Override clipboard write for tests. Default: `navigator.clipboard.writeText`. */
  copyText?: (text: string) => Promise<void>;
  /** Override JSON download handler for tests. */
  downloadFile?: (filename: string, text: string) => void;
}

export interface PhoneView {
  showStart(durationS: number, onStart: () => void): void;
  /** Shown the moment Start is tapped, until the run begins. */
  showStarting(): void;
  showRunning(durationS: number): void;
  /** `sent`: telemetry is on, so the report went to the collector. */
  showReport(r: PhoneReport, sent: boolean, onAgain: () => void): void;
  setUploadStatus(statusText: string): void;
  showError(message: string, onAgain: () => void): void;
  readonly root: HTMLElement;
}

const COPY_FEEDBACK_MS = 2000;

function formatDurationSeconds(durationS: number): { value: string; plural: string } {
  return { value: String(durationS), plural: durationS === 1 ? 'second' : 'seconds' };
}

export function createPhoneView(parent: HTMLElement, opts: PhoneViewOptions = {}): PhoneView {
  const writeClipboard =
    opts.copyText ??
    (async (text: string) => {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(text);
    });
  const downloadJsonFile =
    opts.downloadFile ??
    ((filename: string, text: string) => {
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
    });
  const style = document.createElement('style');
  style.textContent = STYLE;
  const root = document.createElement('div');
  root.className = 'phone-report';
  parent.append(style, root);
  let uploadBadge: HTMLElement | null = null;

  const card = (...children: Node[]): void => {
    const panel = el('div', { class: 'phone-panel' });
    const c = el('div', { class: 'phone-card' });
    c.append(...children);
    panel.append(c);
    root.replaceChildren(panel);
  };

  return {
    root,
    showStart(durationS, onStart) {
      const { value, plural } = formatDurationSeconds(durationS);
      const go = el(
        'button',
        { type: 'button', 'data-phone': 'start' },
        `Start the ${value} second run`,
      );
      go.addEventListener('click', onStart, { once: true });
      card(
        el('h1', {}, 'Phone frame-rate check'),
        el(
          'p',
          {},
          `This walks you along the first ring for ${value} ${plural}, looks up at the arch, then flies up and back down. Hold the phone sideways and leave it alone until the result appears.`,
        ),
        el(
          'p',
          {},
          'The result is shown here and, if telemetry is on, sent to the project so nobody has to copy it.',
        ),
        go,
      );
    },
    showStarting() {
      root.replaceChildren(
        el(
          'div',
          { class: 'phone-status', 'data-phone': 'starting' },
          'Starting… keep the phone sideways',
        ),
      );
    },
    showRunning(durationS) {
      const status = el('div', { class: 'phone-status', 'data-phone': 'running' });
      root.replaceChildren(status);
      const t0 = performance.now();
      const tick = () => {
        if (!status.isConnected) return;
        const left = Math.max(0, Math.ceil(durationS - (performance.now() - t0) / 1000));
        status.textContent =
          left > 0 ? `Measuring… ${left} s left, don't touch the screen` : 'Finishing…';
        setTimeout(tick, 250);
      };
      tick();
    },
    showReport(r, sent, onAgain) {
      const again = el('button', { type: 'button' }, 'Run again');
      again.addEventListener('click', onAgain, { once: true });
      const fps = honestFps(r);
      const verdict =
        r.frames === 0
          ? 'No frames were measured.'
          : fps >= 55 && r.over20 < 0.05
            ? 'Smooth.'
            : fps >= 28
              ? 'Playable, with slow frames.'
              : 'Too slow.';
      const runEl = el('p', { class: 'phone-run', 'data-phone': 'run' }, r.run);
      const copyBtn = el(
        'button',
        { type: 'button', class: 'phone-copy', 'data-phone': 'copy-run' },
        'Copy run id',
      );
      let copySeq = 0;
      let copyTimer: ReturnType<typeof setTimeout> | undefined;
      copyBtn.addEventListener('click', () => {
        copySeq += 1;
        const seq = copySeq;
        clearTimeout(copyTimer);
        void writeClipboard(r.run).then(
          () => {
            if (seq !== copySeq || !copyBtn.isConnected) return;
            copyBtn.textContent = 'Copied';
            copyTimer = setTimeout(() => {
              if (seq === copySeq && copyBtn.isConnected) copyBtn.textContent = 'Copy run id';
            }, COPY_FEEDBACK_MS);
          },
          () => {
            if (seq !== copySeq || !copyBtn.isConnected) return;
            selectElementText(runEl);
            copyBtn.textContent = 'Copy failed';
            copyTimer = setTimeout(() => {
              if (seq === copySeq && copyBtn.isConnected) copyBtn.textContent = 'Copy run id';
            }, COPY_FEEDBACK_MS);
          },
        );
      });
      const runRow = el('div', { class: 'phone-run-row' });
      runRow.append(runEl, copyBtn);
      const jsonText = JSON.stringify(serializePhonePerfRun(r), null, 2);
      const copyJsonBtn = el(
        'button',
        { type: 'button', class: 'phone-copy', 'data-phone': 'copy-json' },
        'Copy JSON',
      );
      copyJsonBtn.addEventListener('click', () => {
        void writeClipboard(jsonText).then(
          () => {
            if (copyJsonBtn.isConnected) copyJsonBtn.textContent = 'Copied JSON';
          },
          () => {
            if (copyJsonBtn.isConnected) copyJsonBtn.textContent = 'Copy JSON failed';
          },
        );
      });
      const downloadJsonBtn = el(
        'button',
        { type: 'button', class: 'phone-copy', 'data-phone': 'download-json' },
        'Download JSON',
      );
      downloadJsonBtn.addEventListener('click', () => {
        downloadJsonFile(`arcward-phone-${r.run}.json`, jsonText);
      });
      const actionsRow = el('div', { class: 'phone-actions' });
      actionsRow.append(copyJsonBtn, downloadJsonBtn);
      uploadBadge = el(
        'span',
        { class: 'phone-upload-badge', 'data-phone': 'upload-status' },
        sent ? 'Uploading /_/perf-run…' : 'Local only (telemetry off)',
      );
      card(
        el('h1', {}, 'Result'),
        el('p', { class: 'phone-big', 'data-phone': 'fps' }, `${fps} fps · ${verdict}`),
        el('p', {}, 'Run id '),
        runRow,
        actionsRow,
        uploadBadge,
        table([
          ['Frame time', `${r.p50} ms median, ${r.p95} ms p95, ${r.worst} ms worst`],
          [
            'Frames',
            `${r.frames} in ${r.measuredS} s: ${r.avgFps} fps overall, ${r.fps} fps at the median`,
          ],
          [`Over ${SLOW_FRAME_MS} ms`, `about ${pct(r.over20)} of ${r.frames} frames`],
          [
            'Canvas',
            `${r.canvas.width}×${r.canvas.height} px (scale ${r.canvas.dpr}, screen ${r.canvas.rawDpr}), quality ${r.quality}`,
          ],
          ['GPU', adapterLine(r)],
          ['Features', r.features.length > 0 ? r.features.join(', ') : 'none reported'],
          [
            'GPU pass times',
            r.timestamps ? 'available' : 'not available on this device (no timestamp queries)',
          ],
          ['Fullscreen', r.fullscreen],
          ['Screen kept on', r.wakeLock],
          ['Sideways lock', r.orientationLock],
          ['First frame', r.firstFrameMs === null ? 'not seen' : `${r.firstFrameMs} ms`],
          ['Errors', r.errors.length > 0 ? r.errors.join('\n') : 'none'],
        ]),
        el(
          'p',
          { 'data-phone': 'sent' },
          sent
            ? 'Sent to the project. Quote the run id if you mention it.'
            : 'Not sent: telemetry is off in this browser, so this result stays on the phone. Turn telemetry on in the game, or add ?telemetry=on to this link, to send it.',
        ),
        again,
      );
    },
    setUploadStatus(statusText) {
      if (uploadBadge?.isConnected) {
        uploadBadge.textContent = statusText;
      }
    },
    showError(message, onAgain) {
      const again = el('button', { type: 'button' }, 'Try again');
      again.addEventListener('click', onAgain, { once: true });
      card(el('h1', {}, 'The run did not finish'), el('p', {}, message), again);
    },
  };
}

export function adapterLine(r: Pick<PhoneReport, 'adapter'>): string {
  const a = r.adapter;
  const parts = [a.vendor, a.architecture, a.device, a.description].filter((s) => !!s);
  return parts.length > 0 ? [...new Set(parts)].join(' · ') : 'not reported';
}

const pct = (share: number) => `${Math.round(share * 1000) / 10}%`;

function table(rows: Array<[string, string]>): HTMLTableElement {
  const t = el('table', {}) as HTMLTableElement;
  for (const [k, v] of rows) {
    const tr = el('tr', {});
    tr.append(el('th', {}, k), el('td', {}, v));
    t.append(tr);
  }
  return t;
}

function selectElementText(node: HTMLElement): void {
  const doc = node.ownerDocument;
  const sel = doc.defaultView?.getSelection?.();
  if (!sel || typeof doc.createRange !== 'function') return;
  const range = doc.createRange();
  range.selectNodeContents(node);
  sel.removeAllRanges();
  sel.addRange(range);
}

function el(tag: string, attrs: Record<string, string>, text?: string): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

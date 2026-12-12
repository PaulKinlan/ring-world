// The DOM lib types speech results but not the on-device recognizer yet.
interface Recognition {
  processLocally: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: (event: SpeechRecognitionEvent) => void;
  onerror: (event: SpeechRecognitionErrorEvent) => void;
  onend: () => void;
}
type Pack = { langs: string[]; processLocally: true };
interface RecognitionApi {
  new (): Recognition;
  available(pack: Pack): Promise<string>;
  install?(pack: Pack): Promise<boolean>;
}

interface Options {
  root: HTMLElement;
  flags: readonly string[];
  lang?: string;
  onTranscript: (text: string) => void;
}

/** Mount in the sidekick panel; dispose and remount when the language changes. */
export function createPushToTalk({
  root,
  flags,
  lang = navigator.language,
  onTranscript,
}: Options) {
  if (!flags.includes('sidekick')) return null;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const panel = document.createElement('div');
  panel.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:0.5em';
  const caption = document.createElement('output');
  caption.style.flexBasis = '100%';
  caption.style.fontSize = 'calc(1em * var(--aw-caption-scale, 1))';
  const aloud = document.createElement('input');
  aloud.type = 'checkbox';
  let speaking: SpeechSynthesisUtterance | null = null;
  function silence() {
    if (speaking) window.speechSynthesis.cancel();
    speaking = null;
  }
  if (window.speechSynthesis && window.SpeechSynthesisUtterance) {
    aloud.addEventListener('change', silence, { signal });
    const label = document.createElement('label');
    label.append(aloud, ' Read replies aloud');
    panel.append(label);
  }
  panel.append(caption);
  root.append(panel);

  const control = document.createElement('button');
  control.type = 'button';
  control.style.minBlockSize = '32px';
  const pack: Pack = { langs: [lang], processLocally: true };
  let active: Recognition | null = null;
  let held: number | string | null = null;
  function showIdle() {
    held = null;
    control.ariaPressed = 'false';
    control.textContent = 'Hold to talk';
  }
  function reset() {
    active = null;
    showIdle();
  }
  function cancel() {
    const session = active;
    reset();
    session?.abort();
  }
  function release(id: string | number) {
    if (held !== id) return;
    showIdle();
    // stop (unlike abort) lets the final recognition result arrive after release.
    active?.stop();
  }

  function enable(Api: RecognitionApi) {
    if (signal.aborted) return;
    control.disabled = false;
    reset();
    function start(id: number | string) {
      if (active || signal.aborted || !control.isConnected) return;
      try {
        const session = new Api();
        // Never make an expando on a cloud-only recognizer look like support.
        if (!('processLocally' in session)) throw new Error('Local speech unavailable');
        session.processLocally = true;
        if (!session.processLocally) throw new Error('Local speech disabled');
        session.lang = lang;
        let delivered = false;
        session.onresult = ({ results }) => {
          const result = results[0];
          if (active !== session || !result?.isFinal) return;
          const text = result[0]?.transcript.trim();
          if (!text || delivered) return;
          delivered = true;
          onTranscript(text);
        };
        session.onend = () => {
          if (active === session) reset();
        };
        session.onerror = ({ error }) => {
          if (active !== session) return;
          reset();
          if (error !== 'no-speech' && error !== 'aborted') control.remove();
        };
        active = session;
        held = id;
        silence();
        control.ariaPressed = 'true';
        control.textContent = 'Listening…';
        session.start();
      } catch {
        reset();
        control.remove();
      }
    }
    control.addEventListener(
      'pointerdown',
      (event) => {
        if (event.button !== 0 || !event.isPrimary || active) return;
        control.setPointerCapture(event.pointerId);
        start(event.pointerId);
      },
      { signal },
    );
    control.addEventListener('pointerup', (event) => release(event.pointerId), { signal });
    for (const type of ['pointercancel', 'lostpointercapture'] as const) {
      control.addEventListener(
        type,
        (event) => {
          if (held === event.pointerId) cancel();
        },
        { signal },
      );
    }
    control.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        if (!event.repeat) start(event.key);
      },
      { signal },
    );
    control.addEventListener('keyup', (event) => release(event.key), { signal });
    control.addEventListener(
      'blur',
      () => {
        if (held !== null) cancel();
      },
      { signal },
    );
    window.addEventListener('blur', cancel, { signal });
    window.addEventListener('pagehide', cancel, { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) cancel();
      },
      { signal },
    );
    panel.prepend(control);
  }

  async function probe() {
    const speech = window as Window & {
      SpeechRecognition?: RecognitionApi;
      webkitSpeechRecognition?: RecognitionApi;
    };
    const Api = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
    if (!Api?.available || !('processLocally' in new Api())) return;
    const status = await Api.available(pack);
    if (signal.aborted) return;
    if (status === 'available') return enable(Api);
    if (!Api.install || (status !== 'downloadable' && status !== 'downloading')) return;
    control.textContent = `Set up on-device speech (${lang})`;
    control.onclick = async () => {
      control.disabled = true;
      control.textContent = `Setting up speech (${lang})…`;
      try {
        if (await Api.install?.(pack)) {
          control.onclick = null;
          enable(Api);
          return;
        }
      } catch {
        // Permission or pack download failed. Never try remote recognition.
      }
      control.disabled = false;
      control.textContent = `Retry on-device speech setup (${lang})`;
    };
    panel.prepend(control);
  }

  return {
    ready: probe().catch(() => {
      /* A policy-blocked probe leaves captions available. */
    }),
    reply(text: string) {
      if (signal.aborted) return;
      caption.textContent = text;
      if (!aloud.checked || held !== null) return;
      silence();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang;
      speaking = utterance;
      utterance.onend = utterance.onerror = () => {
        if (speaking === utterance) speaking = null;
      };
      window.speechSynthesis.speak(utterance);
    },
    dispose() {
      lifetime.abort();
      silence();
      control.onclick = null;
      cancel();
      panel.remove();
    },
  };
}

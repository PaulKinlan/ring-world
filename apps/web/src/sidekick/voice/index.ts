// The DOM lib types speech results but not the on-device recognizer yet.
interface Recognition {
  processLocally: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: () => void;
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
  const notice = document.createElement('span');
  notice.setAttribute('role', 'status');
  const aloud = document.createElement('input');
  aloud.type = 'checkbox';
  let speaking: SpeechSynthesisUtterance | null = null;
  let readAloudFailed = false;
  function silence() {
    readAloudFailed = false;
    if (!speaking) return;
    speaking = null;
    window.speechSynthesis.cancel();
  }
  if (window.speechSynthesis && window.SpeechSynthesisUtterance) {
    aloud.addEventListener('change', silence, { signal });
    const label = document.createElement('label');
    label.append(aloud, ' Read replies aloud');
    panel.append(label);
  }
  panel.append(caption, notice);
  root.append(panel);

  const control = document.createElement('button');
  control.type = 'button';
  control.style.minBlockSize = '32px';
  const pack: Pack = { langs: [lang], processLocally: true };
  let active: Recognition | null = null;
  let held: number | string | null = null;
  const empty = 'Did not hear anything. Hold to try again.';
  let delivered = false;
  function reset(message: string) {
    active = null;
    held = null;
    control.ariaPressed = 'false';
    control.ariaDisabled = 'false';
    control.textContent = 'Hold to talk';
    // Keep a read-aloud error triggered by this turn's synchronous reply visible past onend.
    if (!delivered || !readAloudFailed) notice.textContent = message;
  }
  function cancel() {
    const session = active;
    if (!session) return;
    reset(delivered ? 'Voice input ended.' : 'Talk cancelled. Nothing sent.');
    session.abort();
  }
  function release(id: string | number) {
    if (held !== id) return;
    held = null;
    control.ariaPressed = 'false';
    control.ariaDisabled = 'true';
    notice.textContent = 'Finishing…';
    // stop (unlike abort) lets the final recognition result arrive after release.
    active?.stop();
  }

  function enable(Api: RecognitionApi) {
    if (signal.aborted) return;
    reset('On-device speech ready. Hold to talk.');
    function start(id: number | string) {
      if (active || signal.aborted || !control.isConnected) return;
      delivered = false;
      try {
        const session = new Api();
        // Never make an expando on a cloud-only recognizer look like support.
        if (!('processLocally' in session)) throw new Error('Local speech unavailable');
        session.processLocally = true;
        if (!session.processLocally) throw new Error('Local speech disabled');
        session.lang = lang;
        session.onstart = () => {
          if (active === session && held !== null) notice.textContent = 'Listening…';
        };
        session.onresult = ({ results }) => {
          const result = results[0];
          if (active !== session || !result?.isFinal) return;
          const text = result[0]?.transcript.trim();
          if (!text || delivered) return;
          delivered = true;
          onTranscript(text);
        };
        session.onend = () => {
          if (active === session) reset(delivered ? 'Voice input sent.' : empty);
        };
        session.onerror = ({ error }) => {
          if (active !== session) return;
          if (delivered) return reset('Voice input ended.');
          switch (error) {
            case 'no-speech':
              return reset(empty);
            case 'not-allowed':
            case 'service-not-allowed':
              return reset('Microphone access is blocked. Allow it in site settings, then retry.');
            case 'audio-capture':
              return reset('Check your microphone, then hold to try again.');
            default:
              reset('Voice input stopped. Nothing sent. Hold to retry.');
          }
        };
        active = session;
        held = id;
        silence();
        control.ariaPressed = 'true';
        notice.textContent = 'Starting microphone…';
        session.start();
      } catch {
        reset('Voice input could not start. Nothing sent. Hold to retry.');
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
  }

  async function probe(Api: RecognitionApi) {
    control.onclick = null;
    control.ariaDisabled = 'true';
    notice.textContent = `Checking on-device speech (${lang})…`;
    let status: string;
    try {
      status = await Api.available(pack);
    } catch {
      status = 'unavailable';
    }
    if (signal.aborted) return;
    if (status === 'available') return enable(Api);
    if (!Api.install || (status !== 'downloadable' && status !== 'downloading')) {
      control.remove();
      notice.textContent = `On-device speech unavailable (${lang}).`;
      return;
    }
    control.ariaDisabled = 'false';
    notice.textContent = 'Install the language pack to use voice input.';
    control.textContent = `Set up on-device speech (${lang})`;
    control.onclick = async () => {
      if (control.ariaDisabled === 'true') return;
      control.ariaDisabled = 'true';
      notice.textContent = `Setting up speech (${lang})…`;
      try {
        if (await Api.install?.(pack)) {
          control.onclick = null;
          enable(Api);
          return;
        }
      } catch {
        // Permission or pack download failed. Never try remote recognition.
      }
      control.ariaDisabled = 'false';
      notice.textContent = 'Setup failed. Retry to use voice input.';
      control.textContent = `Retry on-device speech setup (${lang})`;
    };
  }

  // Some hosts expose the API but terminate the renderer on available() (#5849).
  // Inspect only the interface until the player explicitly requests voice input.
  const speech = window as Window & {
    SpeechRecognition?: RecognitionApi;
    webkitSpeechRecognition?: RecognitionApi;
  };
  const Api = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
  if (typeof Api?.available === 'function' && 'processLocally' in Api.prototype) {
    control.textContent = `Check on-device speech (${lang})`;
    control.onclick = () => probe(Api);
    panel.prepend(control);
  }

  return {
    reply(text: string) {
      if (signal.aborted) return;
      caption.textContent = text;
      readAloudFailed = false;
      if (!aloud.checked || held !== null) return;
      silence();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang;
      speaking = utterance;
      utterance.onend = () => {
        if (speaking === utterance) speaking = null;
      };
      function playbackFailed() {
        if (speaking !== utterance) return;
        speaking = null;
        readAloudFailed = true;
        notice.textContent = 'Read-aloud failed. The reply is shown above.';
      }
      utterance.onerror = playbackFailed;
      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        playbackFailed();
      }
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

// ?flags=midi-instruments (task web-midi-instruments, design 47, idea W7): a "Connect a
// keyboard" button in the echo stones bar. A connected MIDI keyboard then plays echo stone
// tones in the ring's own scale, and nearby stones' markers light as they sound. Chrome is
// asked for MIDI access only when the button is pressed. The code loads on demand.
import { obs } from '@arcward/obs';
import type { MidiInstrumentsController } from '../midi-instruments/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const MIDI_INSTRUMENTS_FLAG = 'midi-instruments';

const flag: FeatureFlag = {
  name: MIDI_INSTRUMENTS_FLAG,
  task: 'web-midi-instruments',
  turnsOn:
    'Play echo stone tones from a MIDI keyboard in the ring\'s scale: "Connect a keyboard" in the echo stones bar (asks for MIDI only when pressed)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let ctrl: MidiInstrumentsController | undefined;
    void import('../midi-instruments/boot.ts').then(
      ({ attachMidiInstruments }) => {
        if (stopped) return;
        ctrl = attachMidiInstruments(app);
      },
      (err: unknown) => {
        if (!stopped) obs.error(err, { source: 'midi-instruments-flag' });
      },
    );
    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = undefined;
    };
  },
};

export default flag;

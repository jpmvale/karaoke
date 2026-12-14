// AudioWorklet que muda o tom do áudio (ver pitch-core.js). Recebe { semitones } pela porta.
import { PitchShifter } from "./pitch-core.js";

class PitchShifterProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.shifter = new PitchShifter(2);
    this.port.onmessage = (e) => {
      if (typeof e.data?.semitones === "number") this.shifter.setSemitones(e.data.semitones);
    };
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) {
      for (const ch of output) ch.fill(0);
      // Continua vivo: a entrada volta quando a música tocar de novo.
      return true;
    }
    this.shifter.process(input, output);
    return true;
  }
}

registerProcessor("pitch-shifter", PitchShifterProcessor);

/**
 * Mudança de tom sem mudar a velocidade: vocoder de fase com travamento de fase nos picos
 * (Laroche & Dolson). Cada pico do espectro é movido para a frequência nova junto com a sua
 * "região" de bins vizinhos, o que preserva bem o timbre para alguns semitons de diferença.
 *
 * Usado pelo AudioWorklet (pitch-shifter.js) e testado no Node (test/pitch.test.ts).
 */

const TWO_PI = Math.PI * 2;

class FFT {
  constructor(n) {
    this.n = n;
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((TWO_PI * i) / n);
      this.sin[i] = Math.sin((TWO_PI * i) / n);
    }
  }

  /** FFT complexa no lugar; inverse = true calcula a inversa (sem dividir por n). */
  transform(re, im, inverse) {
    const { n, rev } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sign = inverse ? 1 : -1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const wr = this.cos[k * step];
          const wi = sign * this.sin[k * step];
          const a = start + k;
          const b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
  }
}

class ChannelShifter {
  constructor(n, hop, fft, window) {
    this.n = n;
    this.hop = hop;
    this.fft = fft;
    this.window = window;
    this.input = new Float32Array(n); // últimas n amostras de entrada
    this.acc = new Float32Array(n); // soma das janelas de saída (overlap-add)
    this.queue = new Float32Array(n * 2); // saída pronta, ainda não entregue
    this.queueLen = hop; // começa com "hop" zeros para nunca faltar amostra
    this.sinceFrame = 0;
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this.outRe = new Float64Array(n);
    this.outIm = new Float64Array(n);
    this.mag = new Float64Array(n / 2 + 1);
    this.phase = new Float64Array(n / 2 + 1); // fase acumulada de cada pico
    this.prevPhase = new Float64Array(n / 2 + 1);
    this.lastAnalysis = new Float64Array(n / 2 + 1); // fase de análise do quadro anterior, por bin
    this.peaks = new Int32Array(n / 2 + 1);
  }

  /** Recebe um bloco de entrada e escreve um bloco de saída do mesmo tamanho. */
  process(inp, out, factor) {
    const m = inp.length;
    const { n, hop } = this;
    this.input.copyWithin(0, m);
    this.input.set(inp, n - m);
    this.sinceFrame += m;
    if (this.sinceFrame >= hop) {
      this.sinceFrame -= hop;
      this.frame(factor);
      // As primeiras "hop" amostras do acumulador estão completas.
      this.queue.set(this.acc.subarray(0, hop), this.queueLen);
      this.queueLen += hop;
      this.acc.copyWithin(0, hop);
      this.acc.fill(0, n - hop);
    }
    const k = Math.min(m, this.queueLen);
    out.set(this.queue.subarray(0, k));
    if (k < m) out.fill(0, k);
    this.queue.copyWithin(0, k, this.queueLen);
    this.queueLen -= k;
  }

  frame(factor) {
    const { n, hop, re, im, outRe, outIm, window, mag } = this;
    const half = n / 2;
    for (let i = 0; i < n; i++) {
      re[i] = this.input[i] * window[i];
      im[i] = 0;
    }
    this.fft.transform(re, im, false);

    if (Math.abs(factor - 1) < 1e-4) {
      outRe.set(re);
      outIm.set(im);
      this.phase.fill(0);
      for (let k = 0; k <= half; k++) this.lastAnalysis[k] = Math.atan2(im[k], re[k]);
    } else {
      for (let k = 0; k <= half; k++) mag[k] = re[k] * re[k] + im[k] * im[k];
      const last = this.lastAnalysis;
      // Picos: máximos locais (vizinhos ±2) acima de um piso relativo.
      let max = 0;
      for (let k = 0; k <= half; k++) if (mag[k] > max) max = mag[k];
      const floor = max * 1e-9;
      let np = 0;
      for (let k = 2; k < half - 2; k++) {
        const v = mag[k];
        if (v > floor && v > mag[k - 1] && v >= mag[k + 1] && v > mag[k - 2] && v >= mag[k + 2]) this.peaks[np++] = k;
      }
      outRe.fill(0);
      outIm.fill(0);
      const newPhase = this.prevPhase;
      newPhase.fill(0);
      for (let p = 0; p < np; p++) {
        const peak = this.peaks[p];
        // Frequência real do pico (em bins, fracionária) pela diferença de fase entre quadros.
        const phi = Math.atan2(im[peak], re[peak]);
        let dev = phi - last[peak] - (TWO_PI * peak * hop) / n;
        dev -= TWO_PI * Math.round(dev / TWO_PI);
        const trueBin = peak + (dev * n) / (TWO_PI * hop);
        const shift = trueBin * (factor - 1); // deslocamento exato, em bins
        const target = peak + Math.round(shift);
        if (target >= half) break;
        const start = p > 0 ? peak - Math.floor((peak - this.peaks[p - 1]) / 2) : 0;
        const end = p < np - 1 ? peak + Math.ceil((this.peaks[p + 1] - peak) / 2) : half + 1;
        // Rotação de fase acumulada: mantém a senoide coerente de um quadro para o outro.
        let ph = this.phase[peak] + (TWO_PI * shift * hop) / n;
        ph -= TWO_PI * Math.round(ph / TWO_PI);
        newPhase[peak] = ph;
        const c = Math.cos(ph);
        const s = Math.sin(ph);
        for (let k = start; k < end; k++) {
          const dst = target + (k - peak);
          if (dst < 0 || dst > half) continue;
          outRe[dst] += re[k] * c - im[k] * s;
          outIm[dst] += re[k] * s + im[k] * c;
        }
      }
      this.prevPhase = this.phase;
      this.phase = newPhase;
      for (let k = 0; k <= half; k++) last[k] = Math.atan2(im[k], re[k]);
      // Espectro de sinal real: a metade de cima é o conjugado da de baixo.
      outIm[0] = 0;
      outIm[half] = 0;
      for (let k = 1; k < half; k++) {
        outRe[n - k] = outRe[k];
        outIm[n - k] = -outIm[k];
      }
    }

    this.fft.transform(outRe, outIm, true);
    // Janela de síntese Hann com sobreposição de 4: a soma das janelas² vale 1,5.
    const scale = 1 / (n * 1.5);
    for (let i = 0; i < n; i++) this.acc[i] += outRe[i] * window[i] * scale;
  }
}

export class PitchShifter {
  constructor(channels = 2, n = 2048, hop = 512) {
    this.n = n;
    this.factor = 1;
    const fft = new FFT(n);
    const window = new Float32Array(n);
    for (let i = 0; i < n; i++) window[i] = 0.5 - 0.5 * Math.cos((TWO_PI * i) / n);
    this.channels = Array.from({ length: channels }, () => new ChannelShifter(n, hop, fft, window));
  }

  /** Semitons -> fator de frequência. */
  setSemitones(st) {
    this.factor = Math.pow(2, st / 12);
  }

  /** inputs/outputs: arrays de canais (Float32Array). */
  process(inputs, outputs) {
    for (let c = 0; c < outputs.length; c++) {
      const ch = this.channels[c] ?? (this.channels[c] = new ChannelShifter(this.n, this.channels[0].hop, this.channels[0].fft, this.channels[0].window));
      const inp = inputs[c] ?? inputs[0];
      if (inp) ch.process(inp, outputs[c], this.factor);
      else outputs[c].fill(0);
    }
  }
}

/**
 * Toca vários stems em sincronia, começando antes de baixar tudo.
 *
 * Cada stem é um <audio> (o navegador baixa aos poucos, com Range) ligado à Web Audio API:
 *   <audio> -> MediaElementSource -> ganho do stem -> mix -> mudança de tom (AudioWorklet) -> saída
 *
 * - Velocidade: playbackRate com preservesPitch (o próprio navegador estica o tempo sem mudar o tom).
 * - Tom: AudioWorklet com vocoder de fase (public/worklets/pitch-core.js).
 * - Sincronia: o primeiro stem é o relógio; os outros são corrigidos de leve (ou com um salto, se
 *   se afastarem muito). Se algum stem parar para carregar, todos esperam juntos.
 */
export class StemPlayer {
  readonly ctx = new AudioContext({ latencyHint: "playback" });
  private els = new Map<string, HTMLAudioElement>();
  private gains = new Map<string, GainNode>();
  private volumes = new Map<string, number>();
  private muted = new Set<string>();
  private mix: GainNode;
  /** Saída final da música (depois da mudança de tom). */
  private out: GainNode;
  private mic: { stream: MediaStream; source: MediaStreamAudioSourceNode; wet: GainNode; dry: GainNode; monitor: GainNode; bus: GainNode } | null = null;
  private recorder: MediaRecorder | null = null;
  private recordDest: MediaStreamAudioDestinationNode | null = null;
  private shifter: AudioWorkletNode | null = null;
  private master: HTMLAudioElement | null = null;
  private rate = 1;
  private semitones = 0;
  private syncTimer = 0;
  private waitingForData = false;
  /** Quer tocar (mesmo que esteja esperando dados). */
  playing = false;
  /** Tocando de verdade ou parado esperando dados de algum stem. */
  buffering = false;
  onEnded?: () => void;
  /** A Web Audio deste navegador suporta a mudança de tom. */
  pitchSupported = false;

  constructor() {
    this.mix = this.ctx.createGain();
    this.out = this.ctx.createGain();
    this.out.connect(this.ctx.destination);
    this.mix.connect(this.out);
  }

  get duration(): number {
    const d = this.master?.duration;
    return d && Number.isFinite(d) ? d : 0;
  }

  get currentTime(): number {
    return this.master?.currentTime ?? 0;
  }

  /** Quanto de cada faixa já está no navegador (0 a 1, a menor entre todas). */
  get buffered(): number {
    if (!this.duration) return 0;
    let min = 1;
    for (const el of this.els.values()) {
      const t = el.currentTime;
      let end = 0;
      for (let i = 0; i < el.buffered.length; i++) if (el.buffered.start(i) <= t + 0.5) end = Math.max(end, el.buffered.end(i));
      min = Math.min(min, end / this.duration);
    }
    return min;
  }

  /** Prepara os stems; resolve quando todos podem começar a tocar (não espera o download inteiro). */
  async load(stems: Record<string, string>, onProgress?: (ready: number, total: number) => void) {
    try {
      await this.ctx.audioWorklet.addModule("/worklets/pitch-shifter.js");
      this.shifter = new AudioWorkletNode(this.ctx, "pitch-shifter", { outputChannelCount: [2] });
      this.pitchSupported = true;
    } catch (e) {
      console.warn("Mudança de tom indisponível neste navegador:", e);
    }
    this.route();

    const entries = Object.entries(stems);
    let ready = 0;
    await Promise.all(
      entries.map(
        ([name, url]) =>
          new Promise<void>((resolve, reject) => {
            const el = new Audio();
            el.preload = "auto";
            el.preservesPitch = true;
            const done = () => {
              el.removeEventListener("canplay", done);
              onProgress?.(++ready, entries.length);
              resolve();
            };
            el.addEventListener("canplay", done);
            el.addEventListener("error", () => reject(new Error(`falha ao carregar a faixa ${name}`)), { once: true });
            el.src = url;
            const src = this.ctx.createMediaElementSource(el);
            const gain = this.ctx.createGain();
            src.connect(gain).connect(this.mix);
            this.els.set(name, el);
            this.gains.set(name, gain);
            this.volumes.set(name, 1);
            this.master ??= el;
            el.load();
          }),
      ),
    );
    this.master!.addEventListener("ended", () => {
      this.pauseAll();
      this.playing = false;
      this.onEnded?.();
    });
    for (const el of this.els.values()) {
      el.addEventListener("waiting", () => this.checkBuffering());
      el.addEventListener("canplay", () => this.checkBuffering());
    }
  }

  /** Liga o mix direto na saída (tom normal) ou passando pelo worklet. */
  private route() {
    this.mix.disconnect();
    if (this.shifter && this.semitones !== 0) {
      this.mix.connect(this.shifter).connect(this.out);
    } else {
      this.shifter?.disconnect();
      this.mix.connect(this.out);
    }
  }

  // ---------- Microfone e gravação ----------

  get micOn(): boolean {
    return !!this.mic;
  }

  /**
   * Liga o microfone com eco (reverb). A voz sai nas caixas só se "ouvir" estiver ligado (com fone,
   * para não microfonar); a gravação sempre leva a voz.
   */
  async enableMic(): Promise<void> {
    if (this.mic) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    await this.ctx.resume();
    const source = this.ctx.createMediaStreamSource(stream);
    const bus = this.ctx.createGain();
    const dry = this.ctx.createGain();
    const wet = this.ctx.createGain();
    const reverb = this.ctx.createConvolver();
    reverb.buffer = impulse(this.ctx, 2.2, 2.5);
    const monitor = this.ctx.createGain();
    monitor.gain.value = 0;
    source.connect(dry).connect(bus);
    source.connect(reverb).connect(wet).connect(bus);
    bus.connect(monitor).connect(this.ctx.destination);
    if (this.recordDest) bus.connect(this.recordDest);
    this.mic = { stream, source, wet, dry, monitor, bus };
    this.setEcho(0.35);
  }

  disableMic() {
    if (!this.mic) return;
    for (const t of this.mic.stream.getTracks()) t.stop();
    this.mic.source.disconnect();
    this.mic.bus.disconnect();
    this.mic = null;
  }

  /** Volume da própria voz nas caixas (0 = não ouvir). */
  setMonitor(v: number) {
    this.mic?.monitor.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  /** Quantidade de eco (0 a 1). */
  setEcho(v: number) {
    if (!this.mic) return;
    this.mic.wet.gain.setTargetAtTime(v * 1.2, this.ctx.currentTime, 0.02);
    this.mic.dry.gain.setTargetAtTime(1 - v * 0.4, this.ctx.currentTime, 0.02);
  }

  get recording(): boolean {
    return this.recorder?.state === "recording";
  }

  /** Grava a música (como está tocando) junto com o microfone. */
  startRecording() {
    if (this.recording) return;
    this.recordDest = this.ctx.createMediaStreamDestination();
    this.out.connect(this.recordDest);
    this.mic?.bus.connect(this.recordDest);
    const type = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
    this.recorder = new MediaRecorder(this.recordDest.stream, type ? { mimeType: type, audioBitsPerSecond: 192_000 } : undefined);
    this.recorder.start(1000);
  }

  stopRecording(): Promise<Blob | null> {
    const rec = this.recorder;
    if (!rec || rec.state === "inactive") return Promise.resolve(null);
    const chunks: Blob[] = [];
    return new Promise((resolve) => {
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        this.out.disconnect(this.recordDest!);
        this.mic?.bus.disconnect(this.recordDest!);
        this.recordDest = null;
        this.recorder = null;
        resolve(new Blob(chunks, { type: rec.mimeType || "audio/webm" }));
      };
      rec.requestData();
      rec.stop();
    });
  }

  async play() {
    if (this.playing) return;
    this.playing = true;
    await this.ctx.resume();
    if (this.master && this.master.ended) this.seek(0);
    this.alignAll();
    await this.playAll();
    clearInterval(this.syncTimer);
    this.syncTimer = window.setInterval(() => this.sync(), 200);
  }

  pause() {
    this.playing = false;
    this.buffering = false;
    clearInterval(this.syncTimer);
    this.pauseAll();
    this.alignAll();
  }

  seek(t: number) {
    const to = Math.min(Math.max(t, 0), Math.max(this.duration - 0.05, 0));
    for (const el of this.els.values()) el.currentTime = to;
  }

  setVolume(stem: string, v: number) {
    this.volumes.set(stem, v);
    this.applyGain(stem);
  }

  setMuted(stem: string, m: boolean) {
    if (m) this.muted.add(stem);
    else this.muted.delete(stem);
    this.applyGain(stem);
  }

  /** Velocidade (0.5 a 1.25), sem mudar o tom. */
  setRate(r: number) {
    this.rate = r;
    for (const el of this.els.values()) el.playbackRate = r;
  }

  /** Tom em semitons (-6 a +6), sem mudar a velocidade. */
  setSemitones(st: number) {
    this.semitones = st;
    this.shifter?.port.postMessage({ semitones: st });
    this.route();
  }

  dispose() {
    clearInterval(this.syncTimer);
    this.disableMic();
    if (this.recorder?.state === "recording") this.recorder.stop();
    for (const el of this.els.values()) {
      el.pause();
      el.removeAttribute("src");
      el.load();
    }
    void this.ctx.close();
  }

  private async playAll() {
    await Promise.all([...this.els.values()].map((el) => el.play().catch(() => undefined)));
  }

  private pauseAll() {
    for (const el of this.els.values()) el.pause();
  }

  private alignAll() {
    if (!this.master) return;
    const t = this.master.currentTime;
    for (const el of this.els.values()) if (el !== this.master && Math.abs(el.currentTime - t) > 0.01) el.currentTime = t;
  }

  /** Se algum stem ficou sem dados, pausa todos; quando todos tiverem dados, volta a tocar. */
  private checkBuffering() {
    if (!this.playing) return;
    const starving = [...this.els.values()].some((el) => el.readyState < HTMLMediaElement.HAVE_FUTURE_DATA && !el.ended);
    if (starving && !this.waitingForData) {
      this.waitingForData = true;
      this.buffering = true;
      this.pauseAll();
      this.alignAll();
    } else if (!starving && this.waitingForData) {
      this.waitingForData = false;
      this.buffering = false;
      this.alignAll();
      void this.playAll();
    }
  }

  /** Corrige a deriva dos stems em relação ao relógio (o primeiro stem). */
  private sync() {
    this.checkBuffering();
    if (!this.master || this.waitingForData || this.master.paused) return;
    const t = this.master.currentTime;
    for (const el of this.els.values()) {
      if (el === this.master) continue;
      const drift = el.currentTime - t;
      if (Math.abs(drift) > 0.25) {
        el.currentTime = t;
        el.playbackRate = this.rate;
      } else if (Math.abs(drift) > 0.012) {
        // Acelera ou freia um pouco até alcançar (inaudível com preservesPitch).
        el.playbackRate = this.rate * (1 - Math.max(-0.05, Math.min(0.05, drift * 2)));
      } else if (el.playbackRate !== this.rate) {
        el.playbackRate = this.rate;
      }
    }
  }

  private applyGain(stem: string) {
    const g = this.gains.get(stem);
    if (!g) return;
    const target = this.muted.has(stem) ? 0 : (this.volumes.get(stem) ?? 1);
    g.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015); // rampa curta evita estalos
  }
}

/** Resposta ao impulso de uma sala (ruído com decaimento), para o eco do microfone. */
function impulse(ctx: BaseAudioContext, seconds: number, decay: number): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay) * 0.5;
  }
  return buf;
}

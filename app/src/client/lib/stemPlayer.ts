/**
 * Toca vários stems em sincronia com a Web Audio API.
 * Cada stem vira um AudioBuffer com seu próprio GainNode; todos começam no mesmo instante
 * do relógio do AudioContext, então não há deriva entre eles.
 */
export class StemPlayer {
  readonly ctx = new AudioContext();
  private buffers = new Map<string, AudioBuffer>();
  private gains = new Map<string, GainNode>();
  private sources: AudioBufferSourceNode[] = [];
  private volumes = new Map<string, number>();
  private muted = new Set<string>();
  private startedAt = 0; // ctx.currentTime em que a posição 0 "aconteceria"
  private pausedAt = 0;
  playing = false;
  onEnded?: () => void;

  get duration(): number {
    let d = 0;
    for (const b of this.buffers.values()) d = Math.max(d, b.duration);
    return d;
  }

  get currentTime(): number {
    const t = this.playing ? this.ctx.currentTime - this.startedAt : this.pausedAt;
    return Math.min(Math.max(t, 0), this.duration);
  }

  async load(stems: Record<string, string>, onProgress?: (done: number, total: number) => void) {
    const entries = Object.entries(stems);
    let done = 0;
    await Promise.all(
      entries.map(async ([name, url]) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`falha ao baixar ${name}`);
        const buf = await this.ctx.decodeAudioData(await res.arrayBuffer());
        this.buffers.set(name, buf);
        const gain = this.ctx.createGain();
        gain.connect(this.ctx.destination);
        this.gains.set(name, gain);
        this.volumes.set(name, 1);
        onProgress?.(++done, entries.length);
      }),
    );
  }

  async play() {
    if (this.playing) return;
    await this.ctx.resume();
    const offset = this.pausedAt >= this.duration ? 0 : this.pausedAt;
    const when = this.ctx.currentTime + 0.05;
    this.sources = [];
    for (const [name, buf] of this.buffers) {
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.gains.get(name)!);
      src.start(when, offset);
      this.sources.push(src);
    }
    this.sources[0]?.addEventListener("ended", () => {
      if (this.playing && this.currentTime >= this.duration - 0.1) {
        this.stopSources();
        this.playing = false;
        this.pausedAt = this.duration;
        this.onEnded?.();
      }
    });
    this.startedAt = when - offset;
    this.playing = true;
  }

  pause() {
    if (!this.playing) return;
    this.pausedAt = this.currentTime;
    this.stopSources();
    this.playing = false;
  }

  seek(t: number) {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.pausedAt = Math.min(Math.max(t, 0), this.duration);
    if (wasPlaying) void this.play();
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

  dispose() {
    this.stopSources();
    void this.ctx.close();
  }

  private applyGain(stem: string) {
    const g = this.gains.get(stem);
    if (!g) return;
    const target = this.muted.has(stem) ? 0 : (this.volumes.get(stem) ?? 1);
    g.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015); // rampa curta evita estalos
  }

  private stopSources() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* já parado */
      }
      s.disconnect();
    }
    this.sources = [];
  }
}

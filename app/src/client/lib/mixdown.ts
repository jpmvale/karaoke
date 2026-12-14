/**
 * Junta as faixas escolhidas num WAV, no navegador (ex.: "sem voz" de uma música com demux completo,
 * que não tem uma faixa instrumental pronta).
 */
export async function mixToWav(urls: string[], onProgress?: (fraction: number) => void): Promise<Blob> {
  const decoder = new AudioContext();
  const buffers: AudioBuffer[] = [];
  let done = 0;
  for (const url of urls) {
    const res = await fetch(url);
    if (!res.ok) throw new Error("falha ao baixar uma das faixas");
    buffers.push(await decoder.decodeAudioData(await res.arrayBuffer()));
    onProgress?.((++done / urls.length) * 0.8);
  }
  await decoder.close();
  const rate = buffers[0].sampleRate;
  const length = Math.max(...buffers.map((b) => b.length));
  const ctx = new OfflineAudioContext(2, length, rate);
  for (const b of buffers) {
    const src = ctx.createBufferSource();
    src.buffer = b;
    src.connect(ctx.destination);
    src.start();
  }
  const out = await ctx.startRendering();
  onProgress?.(0.95);
  return encodeWav(out);
}

function encodeWav(b: AudioBuffer): Blob {
  const ch = b.numberOfChannels;
  const n = b.length;
  const data = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const str = (o: number, s: string) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  data.setUint32(4, 36 + n * ch * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, ch, true);
  data.setUint32(24, b.sampleRate, true);
  data.setUint32(28, b.sampleRate * ch * 2, true);
  data.setUint16(32, ch * 2, true);
  data.setUint16(34, 16, true);
  str(36, "data");
  data.setUint32(40, n * ch * 2, true);
  const chans = Array.from({ length: ch }, (_, i) => b.getChannelData(i));
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, chans[c][i]));
      data.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([data], { type: "audio/wav" });
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

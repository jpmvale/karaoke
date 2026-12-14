export interface LyricLine {
  time: number; // segundos
  text: string;
}

const TAG = /\[(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]/g;

/** Converte LRC ("[01:23.45] texto") em linhas ordenadas por tempo. */
export function parseLrc(lrc: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const times = [...raw.matchAll(TAG)].map((m) => Number(m[1]) * 60 + Number(m[2]));
    if (!times.length) continue;
    const text = raw.replace(TAG, "").trim();
    for (const time of times) lines.push({ time, text });
  }
  return lines.sort((a, b) => a.time - b.time);
}

/** Índice da linha ativa no tempo t (busca binária), ou -1 antes da primeira. */
export function activeLine(lines: LyricLine[], t: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** Tira as marcações de tempo e linhas vazias: uma linha de texto por linha. */
export function textLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(TAG, "").trim())
    .filter(Boolean);
}

function stamp(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `[${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}]`;
}

/** Monta um LRC a partir das linhas e dos tempos marcados (linhas sem tempo ficam de fora). */
export function buildLrc(lines: string[], times: (number | null)[], endTime?: number | null): string {
  const out: string[] = [];
  lines.forEach((l, i) => {
    const t = times[i];
    if (t != null) out.push(`${stamp(t)} ${l}`);
  });
  // Linha vazia no fim: a última frase some quando acaba de ser cantada.
  if (endTime != null) out.push(stamp(endTime));
  return out.join("\n");
}

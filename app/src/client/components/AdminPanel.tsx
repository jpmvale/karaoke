import { useCallback, useEffect, useState } from "react";
import type { Settings } from "../../shared/types.ts";
import { api, type Stats } from "../lib/api.ts";
import { fmtBytes, timeAgo } from "../lib/labels.ts";
import { useToast } from "./Toast.tsx";

/** Modelos sugeridos (todos da audio-separator); o campo aceita qualquer outro nome. */
const MODEL_HINTS = {
  vocal: [
    ["model_bs_roformer_ep_317_sdr_12.9755.ckpt", "BS-RoFormer 317 (padrão, melhor voz)"],
    ["model_bs_roformer_ep_368_sdr_12.9628.ckpt", "BS-RoFormer 368"],
    ["mel_band_roformer_kim_ft_unwa.ckpt", "Mel-RoFormer Kim FT (unwa)"],
    ["MDX23C-8KFFT-InstVoc_HQ.ckpt", "MDX23C InstVoc HQ (mais leve)"],
  ],
  multi: [
    ["htdemucs_6s.yaml", "Demucs 6 faixas (padrão)"],
    ["htdemucs_ft.yaml", "Demucs FT (4 faixas, sem guitarra e piano)"],
  ],
  backing: [
    ["mel_band_roformer_karaoke_aufr33_viperx_sdr_10.1956.ckpt", "Mel-RoFormer Karaoke (padrão)"],
    ["UVR_MDXNET_KARA_2.onnx", "MDX-Net Karaoke 2 (mais leve)"],
    ["off", "Não separar o coro"],
  ],
} as const;

const fmtDur = (s: number) => (s < 90 ? `${Math.round(s)} s` : `${(s / 60).toFixed(1)} min`);

export function AdminPanel() {
  const toast = useToast();
  const [stats, setStats] = useState<Stats | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(() => api.stats().then(setStats, (e: Error) => toast(e.message, "error")), [toast]);
  useEffect(() => {
    void refresh();
    api.settings().then(setForm, () => {});
    const t = setInterval(refresh, 15000);
    return () => clearInterval(t);
  }, [refresh]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    try {
      setForm(await api.saveSettings(form));
      toast("Ajustes salvos. Modelos novos valem a partir da próxima música (o PC baixa o modelo no primeiro uso).");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setSaving(false);
    }
  }

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setForm((f) => f && { ...f, [k]: v });
  const disk = stats?.disk;
  const usedPct = disk ? 1 - disk.free / disk.total : 0;

  return (
    <section className="narrow wide-narrow">
      <div className="page-head">
        <h1>Painel do admin</h1>
        <a className="btn" href="#/usuarios">
          👥 Usuários e convites
        </a>
      </div>

      {stats && (
        <div className="stat-grid">
          <div className="panel stat">
            <span className="muted small">Músicas</span>
            <strong>{stats.totals.done}</strong>
            <span className="muted small">
              {stats.totals.pending} na fila · {stats.totals.errors} com erro
            </span>
          </div>
          <div className="panel stat">
            <span className="muted small">Espaço da biblioteca</span>
            <strong>{fmtBytes(stats.totals.bytes)}</strong>
            {disk && (
              <span className="muted small">
                disco: {fmtBytes(disk.free)} livres de {fmtBytes(disk.total)}
              </span>
            )}
            {disk && (
              <div className={`progress ${usedPct > 0.9 ? "danger" : ""}`}>
                <div style={{ width: `${usedPct * 100}%` }} />
              </div>
            )}
          </div>
          {(["karaoke", "full"] as const).map((m) => {
            const r = stats.perMode.find((x) => x.mode === m);
            return (
              <div key={m} className="panel stat">
                <span className="muted small">Tempo médio · {m === "full" ? "6 faixas" : "sem voz"}</span>
                <strong>{r ? fmtDur(r.avg_seconds) : "—"}</strong>
                <span className="muted small">{r ? `${r.n} músicas, média de ${fmtDur(r.avg_duration)} de áudio` : "sem dados ainda"}</span>
              </div>
            );
          })}
        </div>
      )}

      <h2 className="section-title">PCs</h2>
      <div className="panel table">
        {stats?.workers.length === 0 && <p className="muted">Nenhum PC conectou ainda.</p>}
        {stats?.workers.map((w) => (
          <div key={w.id} className="table-row">
            <span className={`pc-status ${w.online ? "pc-on" : "pc-off"}`}>
              <span className="dot" />
            </span>
            <div className="grow">
              <strong>{w.id}</strong> <span className="muted small">{w.gpu ?? "sem GPU informada"}</span>
              <div className="muted small">
                {w.online ? (w.current_song_id ? "separando agora" : "ligado, esperando músicas") : `desligado · visto ${timeAgo(w.last_seen)}`}
                {w.version && ` · versão ${w.version}`}
              </div>
            </div>
            {!w.online && (
              <button className="btn ghost icon" title="Esquecer este PC" onClick={() => api.forgetWorker(w.id).then(refresh)}>
                ✕
              </button>
            )}
          </div>
        ))}
      </div>

      {form && (
        <form className="panel form" onSubmit={save}>
          <h2>Limites por pessoa</h2>
          <p className="muted small">O admin não tem limite. Use 0 para desligar um limite.</p>
          <div className="row">
            <label className="field grow">
              <span>Pedidos esperando na fila</span>
              <input type="number" min={0} value={form.max_pending_per_user} onChange={(e) => set("max_pending_per_user", Number(e.target.value))} />
            </label>
            <label className="field grow">
              <span>Espaço por pessoa (MB)</span>
              <input type="number" min={0} step={100} value={form.quota_mb_per_user} onChange={(e) => set("quota_mb_per_user", Number(e.target.value))} />
            </label>
          </div>

          <h2>Modelos de separação</h2>
          <p className="muted small">
            Em branco usa o que está no <code>worker/.env</code> do PC. Vale para as próximas músicas; para refazer uma, use "Separar de novo" no ⋯ dela.
          </p>
          <ModelField label="Voz" value={form.vocal_model} hints={MODEL_HINTS.vocal} onChange={(v) => set("vocal_model", v)} />
          <ModelField label="Instrumentos (demux completo)" value={form.multi_model} hints={MODEL_HINTS.multi} onChange={(v) => set("multi_model", v)} />
          <ModelField label="Coro (voz principal × backing vocals)" value={form.backing_model} hints={MODEL_HINTS.backing} onChange={(v) => set("backing_model", v)} />
          <div className="modal-actions">
            <button className="btn primary" disabled={saving}>
              Salvar ajustes
            </button>
          </div>
        </form>
      )}

      {stats && stats.errors.length > 0 && (
        <>
          <h2 className="section-title">Erros recentes</h2>
          <div className="panel table">
            {stats.errors.map((e) => (
              <div key={e.id} className="table-row">
                <div className="grow">
                  <strong>{e.title}</strong> <span className="muted">· {e.artist}</span>
                  <div className="muted small error-text">{e.error}</div>
                </div>
                <button className="btn ghost" onClick={() => api.reprocess(e.id, "karaoke").then(refresh, (err: Error) => toast(err.message, "error"))}>
                  Tentar de novo
                </button>
              </div>
            ))}
          </div>
        </>
      )}

      {stats && (
        <>
          <h2 className="section-title">Espaço por pessoa</h2>
          <div className="panel table">
            {stats.perUser.map((u) => (
              <div key={u.username} className="table-row">
                <div className="grow">
                  <strong>{u.username}</strong>
                </div>
                <span className="muted small">
                  {u.songs} músicas · {fmtBytes(u.bytes)}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function ModelField({ label, value, hints, onChange }: { label: string; value: string; hints: readonly (readonly [string, string])[]; onChange: (v: string) => void }) {
  const id = `models-${label.replace(/\W/g, "")}`;
  return (
    <label className="field">
      <span>{label}</span>
      <input list={id} value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder="padrão do PC" />
      <datalist id={id}>
        {hints.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </datalist>
    </label>
  );
}

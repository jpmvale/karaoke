import type { SongStatus, StemName } from "../../shared/types.ts";

export const STATUS_LABEL: Record<SongStatus, string> = {
  queued: "Na fila (aguardando o PC)",
  processing: "Separando no PC…",
  done: "Pronta",
  error: "Erro",
};

export const STEM_LABEL: Record<StemName, string> = {
  vocals: "Voz",
  instrumental: "Instrumental",
  drums: "Bateria",
  bass: "Baixo",
  guitar: "Guitarra",
  piano: "Piano",
  other: "Outros",
};

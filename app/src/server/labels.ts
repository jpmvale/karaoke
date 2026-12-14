import type { StemName } from "../shared/types.ts";

/** Nome da faixa no arquivo baixado. */
export const STEM_FILE_LABEL: Record<StemName, string> = {
  vocals: "Voz",
  backing: "Coro",
  instrumental: "Sem voz",
  drums: "Bateria",
  bass: "Baixo",
  guitar: "Guitarra",
  piano: "Piano",
  other: "Outros",
};

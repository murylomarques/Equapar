/**
 * Leitura conservadora de número digitado ou lido de texto (planilha, IA, formulário).
 * Uma regra só para o sistema inteiro, para que "1800.00" nunca vire 180000:
 * - ponto e vírgula juntos seguem o padrão brasileiro (1.800,00); a ordem inversa (1,800.00) é ambígua;
 * - só vírgula: decimal (1800,00 / 8,33), exceto 1,800 (três casas), que pode ser milhar;
 * - só ponto: decimal (1800.00 / 1800.5), exceto 1.800 (três casas), que pode ser milhar, e 1.800.000;
 * - com "%" no fim, três casas são decimais (8,333% não pode ser milhar);
 * - o ambíguo não é adivinhado: volta com o motivo para a pessoa confirmar.
 */
export type NumeroBr = { n: number; texto: string; casas: number; pct: boolean } | { ambiguo: string; pct: boolean };

export function lerNumeroBr(entrada: string): NumeroBr | null {
  const bruto = (entrada ?? "").trim();
  const pct = /%\s*$/.test(bruto);
  let s = bruto.replace(/^R\$\s*/i, "").replace(/%\s*$/, "").replace(/\s/g, "");
  if (!/^-?[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  const virgula = s.lastIndexOf(",");
  const ponto = s.lastIndexOf(".");
  if (virgula >= 0 && ponto >= 0) {
    if (virgula < ponto) return { ambiguo: "Separadores em ordem incomum; confirme o valor", pct };
    if ((s.match(/,/g) ?? []).length > 1 || !/^-?\d{1,3}(\.\d{3})*,\d+$/.test(s)) return null;
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (virgula >= 0) {
    if ((s.match(/,/g) ?? []).length > 1) return null;
    if (!pct && /^-?\d{1,3},\d{3}$/.test(s)) return { ambiguo: "Vírgula com três casas pode ser decimal ou milhar", pct };
    s = s.replace(",", ".");
  } else if (ponto >= 0) {
    if ((s.match(/\./g) ?? []).length > 1) return { ambiguo: "Mais de um ponto sem separador decimal explícito", pct };
    if (!pct && /^-?\d{1,3}\.\d{3}$/.test(s)) return { ambiguo: "Ponto com três casas pode ser decimal ou milhar", pct };
  }
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return { n, texto: s, casas: s.includes(".") ? s.length - s.indexOf(".") - 1 : 0, pct };
}

/** Mensagem curta para o campo quando o número não pode ser usado. */
export function erroNumeroBr(r: NumeroBr | null, exemplo = "1.800,00"): string | null {
  if (r == null) return `Digite um número, por exemplo ${exemplo}.`;
  if ("ambiguo" in r) return `${r.ambiguo}. Digite com vírgula nos centavos, por exemplo ${exemplo}.`;
  return null;
}

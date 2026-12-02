/**
 * Regras do pedido que não dependem de banco nem de sessão (testáveis em unidade).
 * As ações de servidor em app/app/pedidos/acoes.ts usam estas funções.
 */
import { Prisma, type Pedido } from "@prisma/client";
import type { PlanilhaCustos, LinhaPlanilha } from "./calculo/tipos";
import crypto from "node:crypto";
import { validarPlanilha, VERSAO_REGRA } from "./calculo/motor";
import { calcularPedido, situacaoChecklist } from "./pedido";

type PedidoBase = {
  planilhaAgora: unknown;
  passoAtual: number;
  memoriaAprovadaEm: Date | null;
  estado: string;
  memoriaVersaoAprovadaId?: string | null;
};

/**
 * C1. Trocar a planilha atual (envio de arquivo ou modelo em branco).
 * Se já existe planilha nova (passo 3), ela é refeita a partir da atual no passo 2:
 * apaga a planilha nova e os totais gravados, desfaz a aprovação e volta ao passo 2.
 * `precisaConfirmar` diz se a tela tem de pedir confirmação antes.
 */
export function aoTrocarPlanilhaAtual(p: PedidoBase): { precisaConfirmar: boolean; data: Prisma.PedidoUpdateInput } {
  const temNova = p.planilhaAgora !== null && p.planilhaAgora !== undefined;
  if (!temNova) return { precisaConfirmar: false, data: {} };
  return {
    precisaConfirmar: true,
    data: {
      planilhaAgora: Prisma.DbNull,
      diferencaMensal: null,
      diferencaRetroativa: null,
      passoAtual: Math.min(p.passoAtual, 2),
      ...dadosInvalidarAprovacao(p),
    },
  };
}

/** Campos gravados ao desfazer a aprovação (servem tanto no update "checked" quanto no "unchecked" do Prisma). */
export type DadosAprovacaoDesfeita = { memoriaAprovadaEm?: null; memoriaAprovadaPor?: null; memoriaVersaoAprovadaId?: null; estado?: "EM_ANALISE"; geradoEm?: null };

/** C2. Campos que desfazem a aprovação da memória (vazio se não havia aprovação nem pedido gerado). */
export function dadosInvalidarAprovacao(p: Pick<PedidoBase, "memoriaAprovadaEm" | "estado">): DadosAprovacaoDesfeita {
  const data: DadosAprovacaoDesfeita = {};
  if (p.memoriaAprovadaEm) Object.assign(data, { memoriaAprovadaEm: null, memoriaAprovadaPor: null, memoriaVersaoAprovadaId: null });
  if (p.estado === "CALCULO_VALIDADO") Object.assign(data, { estado: "EM_ANALISE", geradoEm: null });
  return data;
}

// ---------------------------------------------------------------------------
// C3. Pendências para gerar o pedido (uma regra só para todos os passos)
// ---------------------------------------------------------------------------

export type Pendencia = { passo: 1 | 2 | 3 | 4 | 5; mensagem: string };

/** Linhas da planilha nova mudadas à mão (valor, tipo ou base) sem a fonte (cláusula). */
export function linhasSemFonte(antes: PlanilhaCustos, agora: PlanilhaCustos): LinhaPlanilha[] {
  return agora.tipos.flatMap((t) => {
    const ta = antes.tipos.find((x) => x.id === t.id);
    return t.linhas.filter((l) => {
      const la = ta?.linhas.find((x) => x.id === l.id);
      const mudou = !la || la.valor !== l.valor || la.tipo !== l.tipo || la.base !== l.base;
      const e = l.evidencia;
      return mudou && (!l.fonte?.trim() || !e?.instrumento?.trim() || !e.categoria?.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(e.dataBase ?? "") || !e.clausula?.trim() || !e.parcela?.trim());
    });
  });
}

/**
 * Linhas alteradas cuja anualidade ainda não foi respondida (ou "não se aplica" sem motivo).
 * A conferência é uma declaração da pessoa: nunca vem marcada por padrão.
 */
export function anualidadeSemResposta(antes: PlanilhaCustos, agora: PlanilhaCustos): LinhaPlanilha[] {
  return agora.tipos.flatMap((t) => {
    const ta = antes.tipos.find((x) => x.id === t.id);
    return t.linhas.filter((l) => {
      const la = ta?.linhas.find((x) => x.id === l.id);
      const mudou = !la || la.valor !== l.valor || la.tipo !== l.tipo || la.base !== l.base;
      if (!mudou) return false;
      const a = l.evidencia?.anualidade;
      return !a || (a === "NAO_SE_APLICA" && !l.evidencia?.motivoRevisao?.trim());
    });
  });
}

/** Mesma conclusão usada pela tela, aprovação e documentos. */
export function revisoesAnualidade(antes: PlanilhaCustos, agora: PlanilhaCustos): LinhaPlanilha[] {
  return agora.tipos.flatMap((t) => {
    const ta = antes.tipos.find((x) => x.id === t.id);
    return t.linhas.filter((l) => {
      const la = ta?.linhas.find((x) => x.id === l.id);
      const mudou = !la || la.valor !== l.valor || la.tipo !== l.tipo || la.base !== l.base;
      if (!mudou || !l.evidencia) return false;
      if (!l.evidencia.anualidade || l.evidencia.anualidade === "NAO_SE_APLICA") return false; // tratado em anualidadeSemResposta
      if (l.evidencia.anualidade === "REVISAO_NECESSARIA") return true;
      if (l.evidencia.anualidade === "REVISAO_RESOLVIDA" && !l.evidencia.motivoRevisao?.trim()) return true;
      const atual = new Date(`${l.evidencia.dataBase}T00:00:00Z`);
      const anterior = la?.evidencia?.dataBase ? new Date(`${la.evidencia.dataBase}T00:00:00Z`) : null;
      if (!Number.isFinite(atual.getTime())) return true;
      if (!anterior || !Number.isFinite(anterior.getTime())) return false; // primeira repactuação: instrumento informado é a base
      const aniversario = new Date(Date.UTC(anterior.getUTCFullYear() + 1, anterior.getUTCMonth(), anterior.getUTCDate()));
      return atual < aniversario && l.evidencia.anualidade !== "REVISAO_RESOLVIDA";
    });
  });
}

type PedidoPend = Pick<
  Pedido,
  "gatilho" | "convencaoId" | "dataBase" | "dataDeposito" | "descricaoGatilho" | "planilhaAntes" | "planilhaAgora" | "dataReferencia" | "checklist" | "memoriaAprovadaEm"
> & { hashCalculo?: string | null } &
  Partial<
    Pick<
      Pedido,
      | "jornadaAntes"
      | "jornadaDepois"
      | "horasCobertura"
      | "inicioJornada"
      | "cenarioJornada"
      | "jornadaEnquadramento"
      | "retroativoCompetencias"
      | "calculoManual"
      | "calculoManualJustificativa"
      | "retroContarAte"
      | "retroMesIncompleto"
      | "protocoloData"
      | "apostiladoEm"
      | "valoresJaPagos"
    >
  >;

/**
 * Tudo o que impede gerar o pedido, em ordem de passo. `ate` limita aos passos já percorridos
 * (o passo 3 só confere 1 a 3; gerar confere tudo, inclusive a aprovação da memória).
 */
export function pendenciasParaGerar(p: PedidoPend, documentos: { tipo: string }[], ate: 3 | 4 | 5 = 5): Pendencia[] {
  const r: Pendencia[] = [];
  const jornada = p.gatilho === "JORNADA_EC141";
  const conv = p.gatilho !== "OUTRO_CUSTO" && !jornada;
  if (!p.dataBase) r.push({ passo: 1, mensagem: "Falta a data-base." });
  if (conv && !p.convencaoId) r.push({ passo: 1, mensagem: "Falta escolher a convenção." });
  if (conv && !p.dataDeposito) r.push({ passo: 1, mensagem: "Falta a data do depósito da convenção." });
  if (p.gatilho === "OUTRO_CUSTO" && !p.descricaoGatilho) r.push({ passo: 1, mensagem: "Falta descrever qual custo mudou." });
  if (jornada && (!p.jornadaAntes || !p.jornadaDepois || !p.horasCobertura || !p.inicioJornada)) r.push({ passo: 1, mensagem: "Faltam os dados da jornada (antes, depois, horas de cobertura e início)." });
  if (jornada && !p.jornadaEnquadramento) r.push({ passo: 1, mensagem: "Escolha o enquadramento do contrato: ele define o prazo do aditivo e o início dos efeitos." });

  const antes = p.planilhaAntes as unknown as PlanilhaCustos | null;
  const agora = p.planilhaAgora as unknown as PlanilhaCustos | null;
  if (!antes) r.push({ passo: 2, mensagem: "Falta a planilha atual." });
  else {
    const e = validarPlanilha(antes);
    if (e.length) r.push({ passo: 2, mensagem: `Planilha atual: ${e[0]}` });
  }
  if (antes && !agora) r.push({ passo: 3, mensagem: "Falta a planilha nova." });
  if (antes && agora) {
    const calc = calcularPedido(p);
    const c = calc.comparacao;
    if (c?.erros.length) r.push({ passo: 3, mensagem: c.erros[0] });
    if (calc.pendenciaRetroativo) r.push({ passo: 3, mensagem: calc.pendenciaRetroativo });
    if (p.calculoManual && !p.calculoManualJustificativa?.trim()) r.push({ passo: 3, mensagem: "Cálculo manual exige justificativa registrada." });
    else if (jornada && !p.cenarioJornada) r.push({ passo: 3, mensagem: "Escolha o cenário da jornada: manter a cobertura, reduzir as horas ou reorganizar as escalas." });
    // A4 (parecer de 28/11/2026): na jornada, a diferença pode ser positiva, negativa ou zero
    else if (c && Number(c.diferencaMensal) <= 0 && !jornada) r.push({ passo: 3, mensagem: "A planilha nova não aumenta o valor mensal." });
    const sem = jornada ? [] : linhasSemFonte(antes, agora);
    if (sem.length)
      r.push({
        passo: 3,
        mensagem: `Falta completar a fonte (instrumento, categoria, data-base, cláusula e parcela) de: ${sem
          .slice(0, 5)
          .map((l) => l.descricao || "linha sem nome")
          .join(", ")}${sem.length > 5 ? ` e mais ${sem.length - 5}` : ""}.`,
      });
    const semResposta = jornada ? [] : anualidadeSemResposta(antes, agora);
    if (semResposta.length)
      r.push({
        passo: 3,
        mensagem: `Responda a anualidade de: ${semResposta
          .slice(0, 5)
          .map((l) => l.descricao || "linha sem nome")
          .join(", ")}${semResposta.length > 5 ? ` e mais ${semResposta.length - 5}` : ""}. Escolha "Conferida" se já passou um ano desde a data-base anterior, ou "Não se aplica" com o motivo.`,
      });
    const revisar = jornada ? [] : revisoesAnualidade(antes, agora);
    if (revisar.length)
      r.push({ passo: 3, mensagem: `Revisão necessária da anualidade de: ${revisar.slice(0, 5).map((l) => l.descricao).join(", ")}. Registre o motivo e resolva a conclusão antes de fechar.` });
  }
  if (ate >= 4) {
    const faltam = situacaoChecklist(p, documentos).filter((i) => i.situacao === "FALTA");
    if (faltam.length) r.push({ passo: 4, mensagem: `Falta: ${faltam.map((f) => f.nome.toLowerCase()).join("; ")}.` });
  }
  if (ate >= 5 && !aprovacaoValida({ ...p, hashCalculo: p.hashCalculo ?? null }))
    r.push({ passo: 5, mensagem: p.memoriaAprovadaEm ? "A base do cálculo mudou depois da aprovação. A memória precisa ser aprovada de novo." : "A memória de cálculo precisa ser aprovada por Contador ou Dono." });
  return r.filter((x) => x.passo <= ate);
}

/** C3. Totais gravados no pedido (listas e painéis) sempre iguais aos do documento. */
export function totaisGravados(p: Pick<Pedido, "planilhaAntes" | "planilhaAgora" | "dataBase" | "dataReferencia">) {
  const calc = calcularPedido(p);
  const ok = calc.comparacao && !calc.comparacao.erros.length;
  return {
    diferencaMensal: ok ? calc.comparacao!.diferencaMensal : null,
    diferencaRetroativa: ok ? (calc.retroativo?.total ?? null) : null,
  };
}

// ---------------------------------------------------------------------------
// C2.3. Assinatura da base do cálculo aprovada
// ---------------------------------------------------------------------------

/** JSON com chaves em ordem: o mesmo conteúdo gera sempre o mesmo texto. */
export function jsonCanonico(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (Array.isArray(v)) return `[${v.map(jsonCanonico).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${jsonCanonico(o[k])}`)
    .join(",")}}`;
}

export function snapshotCalculo(p: BaseCalculo & Record<string, unknown>) {
  const calc = calcularPedido(p as never);
  return {
    planilhaAntes: p.planilhaAntes,
    planilhaAgora: p.planilhaAgora,
    dataBase: p.dataBase,
    dataReferencia: p.dataReferencia,
    gatilho: p.gatilho,
    retroContarAte: p.retroContarAte ?? "DATA_INFORMADA",
    retroMesIncompleto: p.retroMesIncompleto ?? "DIAS_CORRIDOS",
    regraArredondamento: p.regraArredondamento ?? "DECIMAL_2_CASAS_MEIO_PARA_CIMA_POR_LINHA",
    valoresJaPagos: p.valoresJaPagos == null ? "0" : String(p.valoresJaPagos),
    retroativoCompetencias: p.retroativoCompetencias ?? null,
    fontes: (p.planilhaAgora as unknown as PlanilhaCustos | null)?.tipos.flatMap((t) => t.linhas.map((l) => ({ posto: t.nome, linha: l.descricao, fonte: l.fonte, evidencia: l.evidencia }))) ?? [],
    mensalAntes: calc.comparacao?.mensalAntes ?? null,
    mensalSolicitado: calc.comparacao?.mensalAgora ?? null,
    diferencaMensal: calc.comparacao?.diferencaMensal ?? null,
    retroativoBruto: calc.retroativoBruto ?? calc.retroativo?.total ?? null,
    abatimentos: calc.jaPago ?? "0.00",
    retroativoLiquido: calc.retroativo?.total ?? null,
    versaoRegra: calc.versaoRegra,
  };
}

type BaseCalculo = Pick<Pedido, "planilhaAntes" | "planilhaAgora" | "dataBase" | "dataReferencia" | "gatilho"> &
  Partial<Pick<Pedido, "retroContarAte" | "retroMesIncompleto" | "retroativoCompetencias" | "regraArredondamento" | "calculoManual" | "calculoManualJustificativa">>;

/** SHA-256 de {planilhas, data-base, data de referência, gatilho, versão da regra}. */
export function hashCalculo(p: BaseCalculo): string {
  const base: Record<string, unknown> = { planilhaAntes: p.planilhaAntes, planilhaAgora: p.planilhaAgora, dataBase: p.dataBase, dataReferencia: p.dataReferencia, gatilho: p.gatilho, versaoRegra: VERSAO_REGRA };
  // 5.1: no pedido da jornada, os dados da jornada e o cenário fazem parte da base
  const j = p as unknown as Record<string, unknown>;
  if (p.gatilho === "JORNADA_EC141") for (const k of ["jornadaAntes", "jornadaDepois", "horasCobertura", "cenarioJornada"]) base[k] = j[k] == null ? null : String(j[k]);
  // C6/D4: entram só quando preenchidos (assinaturas antigas continuam valendo)
  if (j.valoresJaPagos != null && Number(j.valoresJaPagos) > 0) base.valoresJaPagos = String(j.valoresJaPagos);
  if (p.gatilho === "JORNADA_EC141" && j.jornadaInicioEfeitos) base.jornadaInicioEfeitos = j.jornadaInicioEfeitos;
  // parecer de 28/11/2026: enquadramento e versão da metodologia entram quando preenchidos
  if (p.gatilho === "JORNADA_EC141" && j.jornadaEnquadramento) base.jornadaEnquadramento = j.jornadaEnquadramento;
  if (p.gatilho === "JORNADA_EC141" && j.metodologiaVersao) base.metodologiaVersao = j.metodologiaVersao;
  // L11: as opções do retroativo entram só quando diferem do padrão (assinaturas antigas continuam valendo)
  if (p.retroContarAte && p.retroContarAte !== "DATA_INFORMADA") base.retroContarAte = p.retroContarAte;
  if (p.retroMesIncompleto && p.retroMesIncompleto !== "DIAS_CORRIDOS") base.retroMesIncompleto = p.retroMesIncompleto;
  if (p.retroContarAte === "DATA_PROTOCOLO" && j.protocoloData) base.corteEfetivo = j.protocoloData;
  if (p.retroContarAte === "DATA_APOSTILAMENTO" && j.apostiladoEm) base.corteEfetivo = j.apostiladoEm;
  if (p.retroativoCompetencias != null) base.retroativoCompetencias = p.retroativoCompetencias;
  if (p.regraArredondamento && p.regraArredondamento !== "DECIMAL_2_CASAS_MEIO_PARA_CIMA_POR_LINHA") base.regraArredondamento = p.regraArredondamento;
  if (p.calculoManual) {
    base.calculoManual = true;
    base.calculoManualJustificativa = p.calculoManualJustificativa ?? null;
  }
  return crypto.createHash("sha256").update(jsonCanonico(base)).digest("hex");
}

/**
 * A memória conta como aprovada só se a base do cálculo é a mesma da aprovação.
 * Aprovações anteriores à assinatura (hashCalculo vazio) continuam valendo.
 */
export function aprovacaoValida(p: BaseCalculo & Pick<Pedido, "memoriaAprovadaEm" | "hashCalculo">): boolean {
  return !!p.memoriaAprovadaEm && (!p.hashCalculo || p.hashCalculo === hashCalculo(p));
}

/**
 * Regra mais rígida, a dos documentos: só é versão final (sem marca de RASCUNHO e com o selo de aprovada)
 * a memória aprovada COM assinatura do cálculo igual à base atual e com a versão aprovada registrada.
 * Aprovação antiga sem assinatura vale para as telas (aprovacaoValida), mas não carimba documento como aprovado.
 * A rota do arquivo final ainda confere a versão no banco (validarDocumentoFinal).
 */
export function versaoFinalValida(p: BaseCalculo & Pick<Pedido, "memoriaAprovadaEm" | "hashCalculo" | "memoriaVersaoAprovadaId">): boolean {
  return !!p.hashCalculo && !!p.memoriaVersaoAprovadaId && aprovacaoValida(p);
}

export const MARCA_RASCUNHO = "RASCUNHO — NÃO APROVADO";

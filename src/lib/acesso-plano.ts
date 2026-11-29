import "server-only";
/**
 * Plano obrigatório (decisão do dono, 29/11/2026: não há plano grátis). Com COBRANCA_EXIGIR_PLANO=true:
 *  - Sem plano: a conta vê a carteira e os prazos (para conhecer) e acompanha pedidos já gerados. Montar e gerar
 *    pedidos, avisos de prazo e IA exigem um plano pago.
 *  - Piloto: um pedido de repactuação gerado, de um contrato com até N postos (50, ou o combinado na fatura),
 *    durante o acesso de 60 dias. O pedido gerado segue acompanhado depois (protocolo, resposta, recebimento).
 *  - Carteira e Assessoria: pedidos sem limite.
 *  - Jornada 40 horas: incluída no anual (Carteira ou Assessoria); nos demais, pacote pago por contrato.
 * Demonstração e equipe interna (PAINEL_EMAILS) não são bloqueadas. Tudo é conferido no servidor.
 */
import { db } from "./db";
import { ehDemo } from "./auth";
import { podeVerPainel } from "./metricas";
import { exigirPlanoLigado, jornadaIncluidaNoPlano } from "./planos";
import { PRECOS, precoJornada40 } from "./precos";
import { temPacoteJornada } from "./cobranca-servidor";
import { ErroUsuario } from "./acao";

type CtxPlano = { usuario: { email: string }; conta: { id: string; plano: string; ciclo: string; demo: boolean; pilotoInicio: Date | null; planoVigenteAte: Date | null } };

export type Bloqueio = {
  motivo: "SEM_PLANO" | "PILOTO_USADO" | "PILOTO_POSTOS" | "PACOTE_JORNADA" | "JORNADA_CONSULTA";
  mensagem: string;
  /** Pacote da jornada: preço do contrato (faixa de postos). */
  valor?: number;
  contratoId?: string;
};

const LINK_COBRANCA = "Configurações › Cobrança";

/** Sem bloqueio para a demonstração, a equipe interna ou com a chave desligada. */
function livre(ctx: CtxPlano) {
  return !exigirPlanoLigado() || ehDemo(ctx) || podeVerPainel(ctx.usuario.email);
}

const SEM_PLANO: Bloqueio = {
  motivo: "SEM_PLANO",
  mensagem: `Montar e gerar pedidos exige um plano: o Piloto (R$ ${PRECOS.pilotoPorPedido.toLocaleString("pt-BR")} pelo primeiro pedido) ou a Carteira. Escolha em ${LINK_COBRANCA}.`,
};

/** Postos que o Piloto cobre: o combinado na fatura do Piloto paga, ou o padrão. */
async function postosDoPiloto(contaId: string) {
  const f = await db.fatura.findFirst({ where: { contaId, plano: "PILOTO", status: "PAGA" }, orderBy: { pagaEm: "desc" }, select: { oferta: true } });
  const n = (f?.oferta as { pilotoPostos?: unknown } | null)?.pilotoPostos;
  return typeof n === "number" && n > 0 ? n : PRECOS.pilotoPostosIncluidos;
}

/** Pedido de repactuação já gerado no Piloto (outro que não `excetoId`). */
async function pedidoDoPiloto(ctx: CtxPlano, excetoId?: string) {
  if (!ctx.conta.pilotoInicio) return null;
  return db.pedido.findFirst({
    where: {
      contrato: { empresa: { contaId: ctx.conta.id } },
      gatilho: { not: "JORNADA_EC141" },
      geradoEm: { gte: ctx.conta.pilotoInicio },
      ...(excetoId ? { id: { not: excetoId } } : {}),
    },
    select: { id: true, contrato: { select: { numero: true } } },
  });
}

async function regraPiloto(ctx: CtxPlano, contrato: { postos: number | null }, excetoPedidoId?: string): Promise<Bloqueio | null> {
  const usado = await pedidoDoPiloto(ctx, excetoPedidoId);
  if (usado)
    return {
      motivo: "PILOTO_USADO",
      mensagem: `O Piloto cobre o primeiro pedido, que já foi gerado (contrato ${usado.contrato.numero}). Para montar outros, assine a Carteira em ${LINK_COBRANCA}: no anual, o valor do Piloto é abatido em até ${PRECOS.pilotoAbatimentoDias} dias.`,
    };
  const max = await postosDoPiloto(ctx.conta.id);
  if ((contrato.postos ?? 0) > max)
    return {
      motivo: "PILOTO_POSTOS",
      mensagem: `O Piloto cobre um contrato de até ${max} postos, e este tem ${contrato.postos}. Fale com a gente para combinar o valor, ou assine a Carteira em ${LINK_COBRANCA}.`,
    };
  return null;
}

async function regraJornada(ctx: CtxPlano, contrato: { id: string; postos: number | null }): Promise<Bloqueio | null> {
  if (jornadaIncluidaNoPlano(ctx.conta.plano as never, ctx.conta.ciclo)) return null;
  if (await temPacoteJornada(ctx.conta.id, contrato.id)) return null;
  const valor = precoJornada40(contrato.postos ?? 0);
  if (valor == null)
    return {
      motivo: "JORNADA_CONSULTA",
      contratoId: contrato.id,
      mensagem: `O pedido da jornada está incluído na Carteira anual. Para este contrato (${contrato.postos} postos), o pacote avulso é sob consulta: fale com a gente.`,
    };
  return {
    motivo: "PACOTE_JORNADA",
    contratoId: contrato.id,
    valor,
    mensagem: `O pedido da jornada está incluído na Carteira anual. No seu plano, ele é o pacote Jornada 40 horas deste contrato: R$ ${valor.toLocaleString("pt-BR")} (as duas etapas, 42 e 40 horas).`,
  };
}

/** Pode começar um pedido para o contrato? (Jornada: começa e monta; o pacote é cobrado na hora de gerar.) */
export async function bloqueioMontar(ctx: CtxPlano, contrato: { id: string; postos: number | null }, jornada = false): Promise<Bloqueio | null> {
  if (livre(ctx)) return null;
  if (ctx.conta.plano === "GRATIS") return SEM_PLANO;
  if (ctx.conta.plano === "PILOTO" && !jornada) return regraPiloto(ctx, contrato);
  return null;
}

/** Pode gerar (ofício, planilha, memória) este pedido? */
export async function bloqueioGerar(ctx: CtxPlano, pedido: { id: string; gatilho: string; contrato: { id: string; postos: number | null } }): Promise<Bloqueio | null> {
  if (livre(ctx)) return null;
  if (ctx.conta.plano === "GRATIS") return SEM_PLANO;
  if (pedido.gatilho === "JORNADA_EC141") return regraJornada(ctx, pedido.contrato);
  if (ctx.conta.plano === "PILOTO") return regraPiloto(ctx, pedido.contrato, pedido.id);
  return null;
}

/** Versão que recusa a ação de servidor com a mensagem. */
export async function exigirPodeMontar(ctx: CtxPlano, contrato: { id: string; postos: number | null }, jornada = false) {
  const b = await bloqueioMontar(ctx, contrato, jornada);
  if (b) throw new ErroUsuario(b.mensagem);
}

/** Lote: o Piloto cobre um pedido de repactuação; montar vários de uma vez é da Carteira. */
export function exigirLote(ctx: CtxPlano, quantos: number, jornada: boolean) {
  if (livre(ctx)) return;
  if (ctx.conta.plano === "GRATIS") throw new ErroUsuario(SEM_PLANO.mensagem);
  if (ctx.conta.plano === "PILOTO" && !jornada && quantos > 1)
    throw new ErroUsuario(`O Piloto cobre um pedido. Para montar pedidos em lote, assine a Carteira em ${LINK_COBRANCA}.`);
}


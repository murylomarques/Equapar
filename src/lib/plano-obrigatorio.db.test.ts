import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "./db";
import { abrirCobrancaDoPlano, abrirCobrancaPacoteJornada, processarEventoPagamento, temPacoteJornada } from "./cobranca-servidor";
import { bloqueioGerar, bloqueioMontar } from "./acesso-plano";


// Decisões do dono (29/11/2026): sem plano grátis; Piloto comprável (1 pedido, até 50 postos, 60 dias);
// Jornada incluída no anual ou pacote por contrato. Conta e contratos fictícios.
process.env.ASAAS_API_KEY = "";
const email = `plano-obrig-${Date.now()}@exemplo.local`;
let contaId = "";
let empresaId = "";
let c30 = ""; // contrato de 30 postos
let c80 = ""; // contrato de 80 postos
let c150 = ""; // contrato de 150 postos
const dia = 86_400_000;
const t0 = new Date("2026-12-01T12:00:00Z");

beforeAll(async () => {
  const u = await db.usuario.create({
    data: {
      nome: "Dono (fictício)",
      email,
      membros: { create: { papel: "DONO", conta: { create: { nome: "Conta de teste do plano obrigatório (fictícia)", empresas: { create: { cnpj: "11222333000181", razaoSocial: "Empresa Teste (fictícia)" } } } } } },
    },
    include: { membros: { include: { conta: { include: { empresas: true } } } } },
  });
  contaId = u.membros[0].contaId;
  empresaId = u.membros[0].conta.empresas[0].id;
  const mk = (numero: string, postos: number) =>
    db.contrato.create({ data: { empresaId, numero, orgao: "Órgão fictício", objeto: "Limpeza (fictício)", postos, maoDeObraDedicada: true, vigenciaInicio: new Date("2026-01-01"), vigenciaFim: new Date("2027-12-31") } });
  c30 = (await mk("FIC-30", 30)).id;
  c80 = (await mk("FIC-80", 80)).id;
  c150 = (await mk("FIC-150", 150)).id;
});
beforeEach(async () => {
  vi.stubEnv("COBRANCA_EXIGIR_PLANO", "true");
  vi.stubEnv("PAINEL_EMAILS", "");
  await db.pedido.deleteMany({ where: { contrato: { empresaId } } });
  await db.fatura.deleteMany({ where: { contaId } });
  await db.conta.update({
    where: { id: contaId },
    data: { plano: "GRATIS", planoPendente: null, planoVigenteAte: null, pilotoInicio: null, renovacaoCancelada: false, mudancaAgendada: null, mudancaAgendadaEm: null, situacaoCobranca: "EM_DIA", carenciaAte: null, ciclo: "MENSAL" },
  });
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await db.eventoCobranca.deleteMany({ where: { id: { startsWith: `po-${contaId}` } } });
  await db.conta.deleteMany({ where: { id: contaId } });
  await db.usuario.deleteMany({ where: { email } });
  await db.aviso.deleteMany({ where: { destino: email } });
  await db.$disconnect();
});

let seq = 0;
const evt = () => `po-${contaId}-${++seq}`;
const conta = () => db.conta.findUniqueOrThrow({ where: { id: contaId } });
const ctx = async () => ({ usuario: { email }, conta: await conta() });
const pagar = (faturaId: string, agora: Date) => processarEventoPagamento({ faturaId, evento: "PAGO", eventoId: evt(), agora });
const pedido = (contratoId: string, gatilho: "NOVA_CONVENCAO" | "JORNADA_EC141" = "NOVA_CONVENCAO", geradoEm: Date | null = null) =>
  db.pedido.create({ data: { contratoId, gatilho, geradoEm, ...(geradoEm ? { estado: "CALCULO_VALIDADO" } : {}) } });

describe("sem plano", () => {
  it("não monta nem gera pedido; com a chave desligada, ninguém é bloqueado", async () => {
    expect((await bloqueioMontar(await ctx(), { id: c30, postos: 30 }))?.motivo).toBe("SEM_PLANO");
    const p = await pedido(c30);
    expect((await bloqueioGerar(await ctx(), { id: p.id, gatilho: p.gatilho, contrato: { id: c30, postos: 30 } }))?.motivo).toBe("SEM_PLANO");
    vi.stubEnv("COBRANCA_EXIGIR_PLANO", "false");
    expect(await bloqueioMontar(await ctx(), { id: c30, postos: 30 })).toBeNull();
  });

  it("a equipe interna (PAINEL_EMAILS) não é bloqueada", async () => {
    vi.stubEnv("PAINEL_EMAILS", email);
    expect(await bloqueioMontar(await ctx(), { id: c30, postos: 30 })).toBeNull();
  });
});

describe("Piloto comprável", () => {
  it("compra: R$ 1.500, ciclo próprio; pago, vira Piloto por 60 dias e marca o início", async () => {
    const r = await abrirCobrancaDoPlano(contaId, "PILOTO", "MENSAL", "PIX", email, t0);
    const f = await db.fatura.findUniqueOrThrow({ where: { id: r.faturaId } });
    expect(f.valor.toFixed(2)).toBe("1500.00");
    expect(f.ciclo).toBe("PILOTO");
    await pagar(r.faturaId, t0);
    const c = await conta();
    expect(c.plano).toBe("PILOTO");
    expect(c.pilotoInicio?.getTime()).toBe(t0.getTime());
    expect(c.planoVigenteAte?.getTime()).toBe(t0.getTime() + 60 * dia);
    expect(c.ciclo).toBe("MENSAL"); // o ciclo da assinatura não vira "PILOTO"
    // Piloto acompanhado: o Dono recebe o que separar para a sessão de abertura
    expect(await db.aviso.count({ where: { destino: email, assunto: "Seu Piloto da Equapar começou" } })).toBe(1);
  });

  it("um Piloto por conta", async () => {
    const r = await abrirCobrancaDoPlano(contaId, "PILOTO", "MENSAL", "PIX", email, t0);
    await pagar(r.faturaId, t0);
    await expect(abrirCobrancaDoPlano(contaId, "PILOTO", "MENSAL", "PIX", email, new Date(t0.getTime() + 61 * dia))).rejects.toThrow(/já foi usado/);
  });

  it("cobre 1 pedido de repactuação de até 50 postos; o pedido gerado pode ser gerado de novo", async () => {
    const r = await abrirCobrancaDoPlano(contaId, "PILOTO", "MENSAL", "PIX", email, t0);
    await pagar(r.faturaId, t0);
    expect((await bloqueioMontar(await ctx(), { id: c80, postos: 80 }))?.motivo).toBe("PILOTO_POSTOS");
    expect(await bloqueioMontar(await ctx(), { id: c30, postos: 30 })).toBeNull();
    const primeiro = await pedido(c30, "NOVA_CONVENCAO", new Date(t0.getTime() + dia));
    expect(await bloqueioGerar(await ctx(), { id: primeiro.id, gatilho: primeiro.gatilho, contrato: { id: c30, postos: 30 } })).toBeNull();
    expect((await bloqueioMontar(await ctx(), { id: c30, postos: 30 }))?.motivo).toBe("PILOTO_USADO");
  });

  it("Piloto sob consulta: valor e postos combinados valem na regra", async () => {
    const r = await abrirCobrancaDoPlano(contaId, "PILOTO", "MENSAL", "PIX", email, t0, { valor: "2500.00", pilotoPostos: 80 });
    expect((await db.fatura.findUniqueOrThrow({ where: { id: r.faturaId } })).valor.toFixed(2)).toBe("2500.00");
    await pagar(r.faturaId, t0);
    expect(await bloqueioMontar(await ctx(), { id: c80, postos: 80 })).toBeNull();
  });

  it("do Piloto em andamento para a Carteira anual: na hora, com o abatimento", async () => {
    const r = await abrirCobrancaDoPlano(contaId, "PILOTO", "MENSAL", "PIX", email, t0);
    await pagar(r.faturaId, t0);
    const quando = new Date(t0.getTime() + 20 * dia);
    const anual = await abrirCobrancaDoPlano(contaId, "CARTEIRA", "ANUAL", "PIX", email, quando);
    // 260 postos × R$ 6 × 10 = R$ 15.600 − R$ 1.500
    expect((await db.fatura.findUniqueOrThrow({ where: { id: anual.faturaId } })).valor.toFixed(2)).toBe("14100.00");
    await pagar(anual.faturaId, quando);
    const c = await conta();
    expect(c.plano).toBe("CARTEIRA");
    expect(c.ciclo).toBe("ANUAL");
  });

  it("o Piloto acaba sozinho em 60 dias: a conta fica sem plano e o Piloto não renova", async () => {
    const r = await abrirCobrancaDoPlano(contaId, "PILOTO", "MENSAL", "PIX", email, t0);
    await pagar(r.faturaId, t0);
    // (renovarAssinaturas é global: não roda aqui para não mexer nas contas dos outros testes; ela só renova Carteira e Assessoria)
    await db.$transaction((tx) => import("./cobranca-servidor").then((m) => m.sincronizarPlano(tx, contaId, new Date(t0.getTime() + 61 * dia))));
    expect((await conta()).plano).toBe("GRATIS");
    expect(await db.fatura.count({ where: { contaId, renovacao: true } })).toBe(0);
  });
});

describe("Jornada 40 horas", () => {
  const jornadaBloqueio = async (contratoId: string, postos: number) => {
    const p = await pedido(contratoId, "JORNADA_EC141");
    return bloqueioGerar(await ctx(), { id: p.id, gatilho: p.gatilho, contrato: { id: contratoId, postos } });
  };

  it("Carteira mensal: pacote por contrato pela faixa (R$ 1.490 até 30, R$ 2.490 até 100, sob consulta acima)", async () => {
    await db.conta.update({ where: { id: contaId }, data: { plano: "CARTEIRA", ciclo: "MENSAL" } });
    expect(await jornadaBloqueio(c30, 30)).toMatchObject({ motivo: "PACOTE_JORNADA", valor: 1490 });
    expect(await jornadaBloqueio(c80, 80)).toMatchObject({ motivo: "PACOTE_JORNADA", valor: 2490 });
    expect((await jornadaBloqueio(c150, 150))?.motivo).toBe("JORNADA_CONSULTA");
    await expect(abrirCobrancaPacoteJornada(contaId, c150, "PIX", email, t0)).rejects.toThrow(/sob consulta/);
  });

  it("Carteira anual: incluída", async () => {
    await db.conta.update({ where: { id: contaId }, data: { plano: "CARTEIRA", ciclo: "ANUAL" } });
    expect(await jornadaBloqueio(c80, 80)).toBeNull();
  });

  it("pacote pago libera só aquele contrato; a fatura do pacote não muda o plano nem trava a renovação", async () => {
    await db.conta.update({ where: { id: contaId }, data: { plano: "CARTEIRA", ciclo: "MENSAL" } });
    const r = await abrirCobrancaPacoteJornada(contaId, c30, "PIX", email, t0);
    const de_novo = await abrirCobrancaPacoteJornada(contaId, c30, "PIX", email, t0);
    expect(de_novo.faturaId).toBe(r.faturaId); // idempotente
    expect(await temPacoteJornada(contaId, c30)).toBe(false);
    await pagar(r.faturaId, t0);
    expect(await temPacoteJornada(contaId, c30)).toBe(true);
    expect(await jornadaBloqueio(c30, 30)).toBeNull();
    expect((await jornadaBloqueio(c80, 80))?.motivo).toBe("PACOTE_JORNADA");
    expect((await conta()).plano).toBe("CARTEIRA");
    await expect(abrirCobrancaPacoteJornada(contaId, c30, "PIX", email, t0)).rejects.toThrow(/já está pago/);
  });

  it("acima de 100 postos: a equipe abre com valor combinado", async () => {
    const r = await abrirCobrancaPacoteJornada(contaId, c150, "PIX", email, t0, { valor: "2990" });
    expect((await db.fatura.findUniqueOrThrow({ where: { id: r.faturaId } })).valor.toFixed(2)).toBe("2990.00");
  });

  it("comprar plano não cancela o pacote em aberto", async () => {
    const pac = await abrirCobrancaPacoteJornada(contaId, c30, "PIX", email, t0);
    await abrirCobrancaDoPlano(contaId, "CARTEIRA", "MENSAL", "PIX", email, t0);
    expect((await db.fatura.findUniqueOrThrow({ where: { id: pac.faturaId } })).status).toBe("ABERTA");
  });
});

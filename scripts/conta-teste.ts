/**
 * Conta de teste em produção (um apelido "+tag" do e-mail do dono, como fulano+teste@gmail.com).
 * Roda no contêiner do worker:
 *
 *   npx tsx --tsconfig tsconfig.worker.json scripts/conta-teste.ts link-confirmacao <email>
 *   npx tsx --tsconfig tsconfig.worker.json scripts/conta-teste.ts vitrine <email>
 *   npx tsx --tsconfig tsconfig.worker.json scripts/conta-teste.ts apagar <email>
 *
 * - link-confirmacao: imprime o link de confirmação do e-mail (o mesmo que vai no e-mail), para o teste seguir sem a caixa.
 * - vitrine: dispara, pelo caminho real (mesmas funções e mesmo envio), os avisos que dependem de prazo e de cobrança,
 *   para o dono ver na caixa de entrada como cada e-mail chega. Cria na conta de teste 3 contratos fictícios
 *   (fim em 55, 25 e 5 dias), um pedido deferido há 31 dias sem apostilamento e uma fatura inerte (cancelada) só para o
 *   aviso de revisão da equipe. Nada vai para o Asaas.
 * - apagar: apaga a conta de teste, o usuário e os contatos do Raio-X desse e-mail.
 * - cobranca-teste: cria uma conta mínima "Teste Asaas (<email>)" com uma fatura avulsa de R$ 5 (sem plano: paga, só
 *   registra) e gera a cobrança Pix no gateway configurado, pelo mesmo caminho do sistema. O pagador é o responsável
 *   pela Equapar (SITE_CPF / SITE_RESPONSAVEL_NOME). Imprime o link de pagamento.
 * - cobranca-status: mostra a fatura de teste e os eventos do webhook que chegaram para ela.
 * - apagar-cobranca-teste: apaga a conta "Teste Asaas (<email>)" (a cobrança no Asaas fica no histórico de lá).
 *
 * Só aceita e-mail com "+" (apelido de teste): nunca mexe numa conta de cliente.
 */
import { db } from "../src/lib/db";
import { tokenConfirmacao } from "../src/lib/confirmacao-email";
import { appUrl } from "../src/lib/mensagens";
import { rodarAvisos } from "../src/lib/avisos";
import { avisarDonos, avisarEquipeRevisao, confirmarCancelamento } from "../src/lib/cobranca-servidor";
import { calcularReembolso } from "../src/lib/reembolso";
import { cobranca, vencimentoNoGateway } from "../src/lib/cobranca";

const [acao, emailBruto] = process.argv.slice(2);
const email = (emailBruto ?? "").trim().toLowerCase();
const DIA = 86_400_000;

function exigirApelido() {
  if (!/^[^@\s+]+\+[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    console.error("Use um e-mail de teste com apelido, como nome+teste@gmail.com.");
    process.exit(2);
  }
}

async function contaDoTeste() {
  const u = await db.usuario.findUnique({ where: { email }, include: { membros: { include: { conta: { include: { empresas: true } } } } } });
  if (!u) throw new Error("usuário de teste não encontrado");
  const m = u.membros.find((x) => x.papel === "DONO");
  if (!m) throw new Error("o usuário de teste não é Dono de nenhuma conta");
  if (m.conta.demo) throw new Error("conta de demonstração: recusado");
  return { u, conta: m.conta };
}

async function linkConfirmacao() {
  const u = await db.usuario.findUnique({ where: { email } });
  if (!u) throw new Error("usuário de teste não encontrado");
  console.log(appUrl(`/confirmar-email?t=${encodeURIComponent(tokenConfirmacao(u.id, u.email))}`));
}

async function vitrine() {
  const inicio = new Date();
  const { u, conta } = await contaDoTeste();
  if (!u.emailVerificadoEm) throw new Error("confirme o e-mail da conta de teste antes (avisos só vão para e-mail confirmado)");
  const base = await db.contrato.findFirst({ where: { empresa: { contaId: conta.id } }, orderBy: { criadoEm: "asc" } });
  if (!base) throw new Error("a conta de teste não tem contrato (rode o teste ponta a ponta antes)");

  // convenção com data-base em dezembro: aviso de 7 dias agora e "chegou" em 01/12
  const empresaId = base.empresaId;
  const convDez =
    (await db.convencao.findFirst({ where: { contaId: conta.id, nome: "CCT Teste Dezembro (fictícia)" } })) ??
    (await db.convencao.create({
      data: { contaId: conta.id, nome: "CCT Teste Dezembro (fictícia)", sindicatos: "Sindicato Teste (fictício)", uf: "SP", cidade: "Cidade Teste", mesDataBase: 12, ano: inicio.getUTCFullYear() },
    }).catch(async (e) => {
      throw new Error(`não criou a convenção de teste: ${(e as Error).message.split("\n").slice(-1)[0]}`);
    }));

  // 3 contratos fictícios copiados do contrato do teste: fim em 55, 25 e 5 dias (avisos de 60, 30 e 7 dias)
  const { id: _id, criadoEm: _c, atualizadoEm: _a, pncpControle: _p, ...molde } = base as typeof base & { atualizadoEm?: Date; pncpControle?: string | null };
  void _id; void _c; void _a; void _p;
  const novos: { numero: string; dias: number; convencaoId: string | null }[] = [
    { numero: "TESTE-60/2026", dias: 55, convencaoId: convDez.id },
    { numero: "TESTE-30/2026", dias: 25, convencaoId: base.convencaoId },
    { numero: "TESTE-7/2026", dias: 5, convencaoId: convDez.id },
  ];
  const criados: Record<string, string> = {};
  for (const n of novos) {
    const ja = await db.contrato.findFirst({ where: { empresaId, numero: n.numero } });
    const c =
      ja ??
      (await db.contrato.create({
        data: { ...(molde as object), numero: n.numero, orgao: "Órgão Teste (fictício)", vigenciaFim: new Date(inicio.getTime() + n.dias * DIA), convencaoId: n.convencaoId, tipoReajuste: "REPACTUACAO", maoDeObraDedicada: true, arquivado: false } as never,
      }));
    criados[n.numero] = c.id;
  }

  // pedido deferido há 31 dias e não apostilado (aviso de apostilamento): cópia do pedido do teste
  const pedidoBase = await db.pedido.findFirst({ where: { contratoId: base.id }, orderBy: { criadoEm: "desc" } });
  if (pedidoBase && !(await db.pedido.findFirst({ where: { contratoId: criados["TESTE-30/2026"] } }))) {
    const { id: _pid, criadoEm: _pc, atualizadoEm: _pa, contratoId: _pk, ...resto } = pedidoBase as typeof pedidoBase & { atualizadoEm?: Date };
    void _pid; void _pc; void _pa; void _pk;
    const limpo = Object.fromEntries(Object.entries(resto).map(([k, v]) => [k, v === null ? undefined : v]));
    await db.pedido
      .create({ data: { ...limpo, contratoId: criados["TESTE-30/2026"], estado: "DEFERIDO", deferidoEm: new Date(inicio.getTime() - 31 * DIA), apostiladoEm: null, recebidoEm: null } as never })
      .catch((e) => console.log(`AVISO: não criou o pedido para o aviso de apostilamento (${(e as Error).message.split("\n").slice(-1)[0]})`));
  }

  // avisos de prazo, data-base, jornada e apostilamento: agora; data-base no dia (01/12); data-base em 30 dias (05/12); resumo da segunda (30/11, 10h)
  const rodadas = [inicio, new Date("2026-12-01T12:00:00Z"), new Date("2026-12-05T12:00:00Z"), new Date("2026-11-30T13:00:00Z")];
  for (const agora of rodadas) console.log(`avisos em ${agora.toISOString()}:`, JSON.stringify(await rodarAvisos({ contaId: conta.id, agora })));

  // cobrança (só e-mail; nada vai ao gateway)
  await avisarDonos(conta.id, "pago", "1500.00", null, null);
  await avisarDonos(conta.id, "atrasada", "1500.00", null, null);
  await avisarDonos(conta.id, "carencia", "1500.00", null, new Date(inicio.getTime() + 10 * DIA));
  const garantia = calcularReembolso(
    { valor: "1500.00", valorEstornado: "0", pagaEm: new Date(inicio.getTime() - 5 * DIA), periodoInicio: new Date(inicio.getTime() - 5 * DIA), ciclo: "MENSAL" } as never,
    { primeiraAssinatura: true, mensalCheio: "297.00", agora: inicio },
  );
  await confirmarCancelamento(conta.id, null, garantia);
  await confirmarCancelamento(conta.id, new Date(inicio.getTime() + 20 * DIA), null);

  // revisão da equipe: fatura inerte (cancelada, sem gateway), já marcada como resolvida para não aparecer no painel
  const f = await db.fatura.create({
    data: { contaId: conta.id, referencia: inicio.toISOString().slice(0, 7), descricao: "Piloto (fatura de teste, sem cobrança)", valor: "1500.00", status: "CANCELADA", canceladaEm: inicio, revisao: "REEMBOLSO_GARANTIA", valorReembolsar: "1500.00" },
  });
  await avisarEquipeRevisao([f.id], [u.email]);
  await db.fatura.update({ where: { id: f.id }, data: { revisaoResolvidaEm: new Date(), revisaoResolvidaPor: "teste" } });

  const enviados = await db.aviso.findMany({ where: { destino: u.email, enviadoEm: { gte: new Date(inicio.getTime() - 60 * 60_000) } }, orderBy: { enviadoEm: "asc" }, select: { tipo: true, assunto: true, status: true, erro: true } });
  console.log(`\nE-mails registrados para a conta de teste (última hora): ${enviados.length}`);
  for (const a of enviados) console.log(`${a.status.padEnd(8)} ${a.tipo.padEnd(18)} ${a.assunto ?? ""}${a.erro ? `  [${a.erro.slice(0, 120)}]` : ""}`);
}

async function apagar() {
  const u = await db.usuario.findUnique({ where: { email }, include: { membros: { include: { conta: { include: { membros: true } } } } } });
  let contas = 0;
  if (u) {
    for (const m of u.membros) {
      // só apaga a conta se ela for só do usuário de teste (e de outros apelidos de teste)
      const outros = await db.usuario.findMany({ where: { id: { in: m.conta.membros.map((x) => x.usuarioId) } }, select: { email: true } });
      if (outros.every((o) => o.email.includes("+")) && !m.conta.demo) {
        await db.conta.delete({ where: { id: m.contaId } });
        contas++;
        for (const o of outros) if (o.email !== email) await db.usuario.deleteMany({ where: { email: o.email, membros: { none: {} } } });
      }
    }
    await db.usuario.delete({ where: { id: u.id } });
  }
  const leads = await db.lead.deleteMany({ where: { email } });
  console.log(`Apagado: ${contas} conta(s), ${u ? 1 : 0} usuário, ${leads.count} contato(s) do Raio-X.`);
}

const nomeContaAsaas = () => `Teste Asaas (${email})`;

async function cobrancaTeste() {
  const g = cobranca();
  const cpf = (process.env.SITE_CPF ?? "").replace(/\D/g, "");
  if (cpf.length !== 11) throw new Error("SITE_CPF não está configurado: o pagador do teste é o responsável pela Equapar");
  const ja = await db.conta.findFirst({ where: { nome: nomeContaAsaas() }, include: { faturas: true } });
  if (ja?.faturas.some((f) => f.status === "ABERTA")) throw new Error(`já existe uma cobrança de teste aberta (fatura ${ja.faturas[0].id}); use cobranca-status`);
  const conta = ja ?? (await db.conta.create({ data: { nome: nomeContaAsaas() } }));
  const hoje = new Date();
  const f = await db.fatura.create({
    data: { contaId: conta.id, referencia: hoje.toISOString().slice(0, 7), descricao: "Teste de cobrança Equapar (R$ 5,00)", valor: "5.00", status: "ABERTA", vencimento: hoje, metodo: "PIX" },
  });
  const clienteId = await g.garantirCliente({ contaId: conta.id, nome: process.env.SITE_RESPONSAVEL_NOME?.trim() || "Responsável Equapar", cpfCnpj: cpf, email, clienteIdAtual: conta.gatewayClienteId });
  const c = await g.criarCobranca({ clienteId, valor: "5.00", vencimento: vencimentoNoGateway(hoje), descricao: f.descricao, referenciaExterna: f.id, metodo: "PIX" });
  await db.conta.update({ where: { id: conta.id }, data: { gatewayClienteId: clienteId } });
  await db.fatura.update({ where: { id: f.id }, data: { gatewayId: c.id, linkPagamento: c.link } });
  console.log(`modo do gateway: ${g.modo}
fatura: ${f.id}
cobrança: ${c.id}
link de pagamento: ${c.link}`);
}

async function cobrancaStatus() {
  const conta = await db.conta.findFirst({ where: { nome: nomeContaAsaas() }, include: { faturas: { orderBy: { criadoEm: "desc" } } } });
  if (!conta) throw new Error("não há conta de teste do Asaas para esse e-mail");
  for (const f of conta.faturas) {
    console.log(`fatura ${f.id}: ${f.status} · R$ ${f.valor} · cobrança ${f.gatewayId ?? "-"} · paga em ${f.pagaEm?.toISOString() ?? "-"}`);
    const ev = await db.eventoCobranca.findMany({ where: { OR: [{ faturaId: f.id }, ...(f.gatewayId ? [{ gatewayId: f.gatewayId }] : [])] }, orderBy: { recebidoEm: "asc" } });
    for (const e of ev) console.log(`  evento ${e.tipo} · ${e.resultado ?? ""} · ${e.recebidoEm.toISOString()}`);
  }
}

async function apagarCobrancaTeste() {
  const r = await db.conta.deleteMany({ where: { nome: nomeContaAsaas(), demo: false, membros: { none: {} } } });
  console.log(`Apagada(s): ${r.count} conta(s) de teste do Asaas.`);
}

exigirApelido();
const acoes: Record<string, () => Promise<void>> = {
  "link-confirmacao": linkConfirmacao,
  vitrine,
  apagar,
  "cobranca-teste": cobrancaTeste,
  "cobranca-status": cobrancaStatus,
  "apagar-cobranca-teste": apagarCobrancaTeste,
};
const run = acoes[acao] ?? null;
if (!run) {
  console.error(`Ação: ${Object.keys(acoes).join(" | ")}`);
  process.exit(2);
}
run()
  .catch((e) => {
    console.error("FALHOU:", (e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());

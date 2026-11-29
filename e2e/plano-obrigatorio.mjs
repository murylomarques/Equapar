// Plano obrigatório (29/11/2026), no navegador, com COBRANCA_EXIGIR_PLANO=true no servidor:
// sem plano → faixa e "Novo pedido" bloqueado; Piloto comprado em Cobrança (simulação) → pode começar o pedido;
// Carteira mensal → passo 5 da jornada oferece o pacote do contrato. Conta fictícia de exemplo; volta ao estado original.
import { BASE, db, navegador, entrarComoDono, conferir, fim } from "./bloqueadoras/util.mjs";

const dono = await db.usuario.findUnique({ where: { email: "dono@exemplo.local" }, include: { membros: true } });
const contaId = dono.membros[0].contaId;
const original = await db.conta.findUnique({
  where: { id: contaId },
  select: { plano: true, planoPendente: true, ciclo: true, situacaoCobranca: true, carenciaAte: true, planoVigenteAte: true, renovacaoCancelada: true, mudancaAgendada: true, mudancaAgendadaEm: true, pilotoInicio: true },
});
const faturasAntes = (await db.fatura.findMany({ where: { contaId }, select: { id: true } })).map((f) => f.id);
const abertasAntes = await db.fatura.findMany({ where: { contaId, status: { in: ["ABERTA", "FALHOU"] } }, select: { id: true, status: true } });
// períodos pagos de testes anteriores valeriam mais que o Piloto: ficam vencidos durante o teste e voltam no fim
const pagasAtivas = await db.fatura.findMany({ where: { contaId, status: "PAGA", periodoFim: { gt: new Date() } }, select: { id: true, periodoFim: true } });
await db.fatura.updateMany({ where: { id: { in: pagasAtivas.map((f) => f.id) } }, data: { periodoFim: new Date("2000-01-01") } });
const contrato = await db.contrato.findFirst({ where: { empresa: { contaId }, arquivado: false, postos: { lte: 50 } }, orderBy: { postos: "asc" } });
if (!contrato) throw new Error("a conta de exemplo precisa de um contrato com até 50 postos");
const pedidosAntes = (await db.pedido.findMany({ where: { contratoId: contrato.id }, select: { id: true } })).map((p) => p.id);
const semPedidoAberto = await db.pedido.findMany({ where: { contratoId: contrato.id, estado: { in: ["EM_ANALISE", "CALCULO_VALIDADO"] } }, select: { id: true, estado: true } });
// "Novo pedido" redireciona se houver pedido aberto: os abertos ficam como INDEFERIDO durante o teste e voltam no fim
await db.pedido.updateMany({ where: { id: { in: semPedidoAberto.map((p) => p.id) } }, data: { estado: "INDEFERIDO" } });
await db.conta.update({
  where: { id: contaId },
  data: { plano: "GRATIS", planoPendente: null, planoVigenteAte: null, pilotoInicio: null, renovacaoCancelada: false, mudancaAgendada: null, mudancaAgendadaEm: null, situacaoCobranca: "EM_DIA", carenciaAte: null, ciclo: "MENSAL" },
});

const b = await navegador();
try {
  const p = await entrarComoDono(await b.newContext());
  await p.goto(`${BASE}/app/hoje`);
  conferir((await p.getByText("Sua conta está sem plano.").count()) > 0, "sem plano: a faixa no topo mostra o caminho");
  await p.goto(`${BASE}/app/pedidos/novo?contrato=${contrato.id}`);
  conferir((await p.getByText("Para montar o pedido, escolha um plano").count()) > 0, "sem plano: Novo pedido mostra os planos em vez de Começar");
  conferir((await p.getByRole("button", { name: "Começar" }).count()) === 0, "sem plano: não há botão Começar");

  await p.goto(`${BASE}/app/configuracoes?aba=cobranca`);
  await p.getByRole("radio", { name: /^Piloto/ }).check();
  await p.getByRole("button", { name: "Ver o que muda" }).click();
  await p.getByText("Contratar o Piloto").first().waitFor();
  conferir((await p.getByText(/R\$\s?1\.500,00/).count()) > 0, "a previsão mostra R$ 1.500 do Piloto");
  await p.getByRole("button", { name: "Abrir a cobrança" }).click();
  await p.getByText(/Cobrança aberta/).first().waitFor();
  const aberta = await db.fatura.findFirst({ where: { contaId, id: { notIn: faturasAntes }, status: "ABERTA", plano: "PILOTO" } });
  conferir(aberta?.ciclo === "PILOTO" && aberta.valor.toFixed(2) === "1500.00", "fatura do Piloto: R$ 1.500, ciclo próprio");
  await p.reload();
  await p.locator("li.item-doc", { hasText: aberta.descricao }).filter({ hasText: "em aberto" }).getByRole("button", { name: "Simular pagamento" }).first().click();
  for (let i = 0; i < 30 && (await db.fatura.findUnique({ where: { id: aberta.id } })).status !== "PAGA"; i++) await p.waitForTimeout(500);
  const conta = await db.conta.findUnique({ where: { id: contaId } });
  conferir(conta.plano === "PILOTO" && !!conta.pilotoInicio, "pago: a conta passa ao Piloto");

  await p.goto(`${BASE}/app/pedidos/novo?contrato=${contrato.id}`);
  conferir((await p.getByRole("button", { name: "Começar" }).count()) === 1, "no Piloto: Novo pedido libera o Começar");

  // Carteira mensal: o pedido da jornada no passo 5 oferece o pacote do contrato
  await db.conta.update({ where: { id: contaId }, data: { plano: "CARTEIRA", ciclo: "MENSAL" } });
  const pj = await db.pedido.create({ data: { contratoId: contrato.id, gatilho: "JORNADA_EC141", passoAtual: 5 } });
  await p.goto(`${BASE}/app/pedidos/${pj.id}/passo/5`);
  conferir((await p.getByText("Pacote Jornada 40 horas").count()) > 0, "Carteira mensal: o passo 5 da jornada mostra o pacote");
  conferir((await p.getByRole("button", { name: /Comprar o pacote \(R\$/ }).count()) === 1, "o Dono vê o botão de comprar o pacote com o preço");
  await db.conta.update({ where: { id: contaId }, data: { ciclo: "ANUAL" } });
  await p.reload();
  conferir((await p.getByText("Pacote Jornada 40 horas").count()) === 0, "Carteira anual: a jornada está incluída");
} finally {
  await db.pedido.deleteMany({ where: { contratoId: contrato.id, id: { notIn: pedidosAntes } } });
  for (const x of semPedidoAberto) await db.pedido.update({ where: { id: x.id }, data: { estado: x.estado } });
  await db.fatura.deleteMany({ where: { contaId, id: { notIn: faturasAntes } } });
  for (const f of abertasAntes) await db.fatura.update({ where: { id: f.id }, data: { status: f.status, canceladaEm: null, motivoCancelamento: null } });
  for (const f of pagasAtivas) await db.fatura.update({ where: { id: f.id }, data: { periodoFim: f.periodoFim } });
  await db.conta.update({ where: { id: contaId }, data: original });
  await fim(b);
}

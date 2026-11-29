/**
 * Cobranças abertas pela equipe para um cliente (decisão do dono, 29/11/2026). Roda no contêiner do worker:
 *
 *   npx tsx --tsconfig tsconfig.worker.json scripts/cobranca-manual.ts piloto  <email-do-dono> [--valor 2500 --postos 80]
 *   npx tsx --tsconfig tsconfig.worker.json scripts/cobranca-manual.ts jornada <email-do-dono> <numero-do-contrato> [--valor 2990]
 *   npx tsx --tsconfig tsconfig.worker.json scripts/cobranca-manual.ts status  <email-do-dono>
 *
 * - piloto: abre a fatura do Piloto (R$ 1.500, contrato de até 50 postos, acesso de 60 dias) na conta do cliente e manda o
 *   link de pagamento por e-mail ao Dono. Acima de 50 postos ("sob consulta"): --valor e --postos combinados com o cliente.
 *   Pago, o Piloto começa sozinho e o abatimento no anual (60 dias) funciona sozinho.
 * - jornada: abre o pacote Jornada 40 horas de um contrato (preço pela faixa de postos, ou --valor acima de 100 postos).
 * - status: mostra plano, acesso e faturas da conta.
 * O cliente também pode contratar sozinho em Configurações › Cobrança (Piloto) ou no passo 5 do pedido (pacote).
 */
import Decimal from "decimal.js";
import { db } from "../src/lib/db";
import { abrirCobrancaDoPlano, abrirCobrancaPacoteJornada } from "../src/lib/cobranca-servidor";
import { appUrl, enviar } from "../src/lib/mensagens";
import { reais } from "../src/lib/format";

const args = process.argv.slice(2);
const [acao, emailBruto, terceiro] = args;
const email = (emailBruto ?? "").trim().toLowerCase();
const opcao = (nome: string) => {
  const i = args.indexOf(`--${nome}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function contaDoDono() {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("informe o e-mail do Dono da conta");
  const m = await db.membro.findFirst({ where: { papel: "DONO", usuario: { email }, conta: { demo: false } }, include: { conta: true, usuario: true }, orderBy: { criadoEm: "asc" } });
  if (!m) throw new Error("nenhuma conta com esse e-mail como Dono");
  return m;
}

function valorOpcional() {
  const v = opcao("valor");
  if (v == null) return undefined;
  const d = new Decimal(v.replace(",", "."));
  if (!d.isFinite() || d.lte(0)) throw new Error("--valor inválido");
  return d;
}

async function avisar(contaId: string, destino: string, nome: string, assunto: string, oQue: string, valor: string, link: string) {
  const pagar = link && !link.startsWith("/") ? link : appUrl("/app/configuracoes?aba=cobranca#faturas");
  await enviar({
    contaId,
    tipo: "COBRANCA",
    canal: "EMAIL",
    destino,
    chave: `cobranca-manual:${contaId}:${assunto}:${Date.now()}`,
    assunto,
    corpo: `Olá, ${nome.split(" ")[0]}.\n\nSegue a cobrança de ${oQue}: ${reais(valor)}.\n\nPagar (Pix, boleto ou cartão): ${pagar}\n\nAssim que o pagamento for confirmado, a liberação é automática. As faturas ficam em ${appUrl("/app/configuracoes?aba=cobranca")}.`,
  });
  return pagar;
}

async function piloto() {
  const m = await contaDoDono();
  const valor = valorOpcional();
  const postos = opcao("postos") ? Number(opcao("postos")) : undefined;
  if (postos != null && !(Number.isInteger(postos) && postos > 0)) throw new Error("--postos inválido");
  if ((valor == null) !== (postos == null)) throw new Error("use --valor e --postos juntos (Piloto sob consulta)");
  const r = await abrirCobrancaDoPlano(m.contaId, "PILOTO", "MENSAL", "ESCOLHER", m.usuario.email, new Date(), { valor, pilotoPostos: postos });
  const pagar = await avisar(m.contaId, m.usuario.email, m.usuario.nome, "Equapar: cobrança do Piloto", "Piloto da Equapar (primeiro pedido de repactuação)", r.valor, r.link);
  console.log(`Piloto aberto para ${m.conta.nome}: ${reais(r.valor)} (${r.modo}). Link: ${pagar}`);
}

async function jornada() {
  const m = await contaDoDono();
  const numero = (terceiro ?? "").trim();
  if (!numero || numero.startsWith("--")) throw new Error("informe o número do contrato");
  const contratos = await db.contrato.findMany({ where: { numero, empresa: { contaId: m.contaId } }, select: { id: true, numero: true, orgao: true } });
  if (contratos.length !== 1) throw new Error(contratos.length ? "mais de um contrato com esse número nesta conta" : "contrato não encontrado nesta conta");
  const r = await abrirCobrancaPacoteJornada(m.contaId, contratos[0].id, "ESCOLHER", m.usuario.email, new Date(), { valor: valorOpcional() });
  const pagar = await avisar(m.contaId, m.usuario.email, m.usuario.nome, "Equapar: pacote Jornada 40 horas", `pacote Jornada 40 horas do contrato ${numero} (${contratos[0].orgao})`, r.valor, r.link);
  console.log(`Pacote da jornada aberto (contrato ${numero}): ${reais(r.valor)} (${r.modo}). Link: ${pagar}`);
}

async function status() {
  const m = await contaDoDono();
  const c = m.conta;
  console.log(`${c.nome} · plano ${c.plano} · ciclo ${c.ciclo} · acesso até ${c.planoVigenteAte?.toISOString().slice(0, 10) ?? "-"} · Piloto desde ${c.pilotoInicio?.toISOString().slice(0, 10) ?? "-"}`);
  const fs = await db.fatura.findMany({ where: { contaId: c.id }, orderBy: { criadoEm: "desc" }, take: 20 });
  for (const f of fs) console.log(`- ${f.criadoEm.toISOString().slice(0, 10)} ${f.status.padEnd(9)} ${reais(f.valor.toFixed(2)).padStart(12)}  ${f.descricao}${f.revisao ? ` [revisar: ${f.revisao}]` : ""}`);
}

const acoes: Record<string, () => Promise<void>> = { piloto, jornada, status };
const run = acoes[acao ?? ""];
if (!run) {
  console.error("Ações: piloto <email> [--valor V --postos N] | jornada <email> <contrato> [--valor V] | status <email>");
  process.exit(2);
}
run()
  .catch((e) => {
    console.error("FALHOU:", (e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());

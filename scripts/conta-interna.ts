/**
 * Conta interna da equipe Equapar (sem empresa e sem CNPJ), para quem está em PAINEL_EMAILS abrir o painel interno.
 * Roda no contêiner do worker:
 *
 *   npx tsx --tsconfig tsconfig.worker.json scripts/conta-interna.ts criar <email> "<nome>"
 *
 * Cria a conta "Equapar (interno)", o usuário SEM senha e o vínculo de Dono, e manda para o e-mail o link de definir a
 * senha (o mesmo do "esqueci a senha"; ao definir a senha, o e-mail fica confirmado). Os termos são aceitos pela
 * própria pessoa no primeiro acesso. Só aceita e-mail que esteja em PAINEL_EMAILS; recusa se o e-mail já tiver usuário.
 * A conta não entra nas métricas de clientes do painel (ativação e "Para ligar").
 */
import { db } from "../src/lib/db";
import { emailsDoPainel } from "../src/lib/metricas";
import { tokenRedefinicao } from "../src/lib/redefinir-senha";
import { appUrl, enviar } from "../src/lib/mensagens";

const [acao, emailBruto, nomeBruto] = process.argv.slice(2);
const email = (emailBruto ?? "").trim().toLowerCase();
const nome = (nomeBruto ?? "").trim();

async function criar() {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !nome) throw new Error('uso: criar <email> "<nome>"');
  if (!emailsDoPainel().includes(email)) throw new Error("o e-mail precisa estar em PAINEL_EMAILS antes");
  if (await db.usuario.findUnique({ where: { email } })) throw new Error('já existe usuário com esse e-mail: use o "esqueci a senha" do site');
  const { usuario } = await db.$transaction(async (tx) => {
    const conta = await tx.conta.create({
      data: { nome: "Equapar (interno)" },
    });
    const usuario = await tx.usuario.create({ data: { nome, email } });
    await tx.membro.create({
      data: { usuarioId: usuario.id, contaId: conta.id, papel: "DONO" },
    });
    return { usuario };
  });
  const link = appUrl(`/redefinir-senha?t=${encodeURIComponent(tokenRedefinicao(usuario))}`);
  const r = await enviar({
    contaId: null,
    tipo: "REDEFINIR_SENHA",
    canal: "EMAIL",
    destino: email,
    chave: `conta-interna:${usuario.id}`,
    assunto: "Defina sua senha na Equapar",
    corpo: `Olá, ${nome.split(" ")[0]}.\n\nSua conta interna da Equapar foi criada (acesso ao painel interno). Para definir sua senha, abra o link abaixo. Ele vale por 1 hora e serve uma vez só:\n\n${link}\n\nSe o link vencer, use "Esqueci a senha" em ${appUrl("/entrar")}.`,
  });
  console.log(`Conta interna criada para ${email}. E-mail com o link de senha: ${JSON.stringify(r)}`);
}

const run = acao === "criar" ? criar : null;
if (!run) {
  console.error("Ação: criar");
  process.exit(2);
}
run()
  .catch((e) => {
    console.error("FALHOU:", (e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());

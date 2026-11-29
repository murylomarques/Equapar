/**
 * Avalia a leitura de planilha de custos em PDF com IA, contra uma planilha FICTÍCIA gerada aqui (valores inventados,
 * conferidos por construção). Passa pelo orçamento de avaliação (IA_ORCAMENTO_AVALIACAO_USD_MES) e usa IA_MODELO.
 *
 *   npx tsx --tsconfig tsconfig.worker.json --env-file=.env scripts/avaliar-ia-planilha.ts
 *
 * Cria uma conta temporária só para o livro de uso (UsoIa) e apaga no fim. Mostra acertos, erros (valor, módulo ou tipo
 * diferentes), omissões e linhas a mais (ex.: totais que deviam ser ignorados).
 */
import { PDFDocument, StandardFonts } from "pdf-lib";
import { db } from "../src/lib/db";
import { lerPlanilhaPdf } from "../src/lib/ia";

type Esperada = { descricao: string; modulo: string; tipo: "VALOR" | "PERCENTUAL"; valor: string };

// Planilha fictícia de um posto de servente (44 h), no formato do Anexo VII-D. Totais aparecem e devem ser ignorados.
const LINHAS: (Esperada | { total: string; valor: string })[] = [
  { descricao: "Salário base", modulo: "M1", tipo: "VALOR", valor: "1850.00" },
  { descricao: "Adicional de insalubridade (20% do salário mínimo)", modulo: "M1", tipo: "VALOR", valor: "303.60" },
  { total: "Total do Módulo 1", valor: "2153.60" },
  { descricao: "13º salário", modulo: "M2_1", tipo: "PERCENTUAL", valor: "8.33" },
  { descricao: "Férias e adicional de férias", modulo: "M2_1", tipo: "PERCENTUAL", valor: "12.10" },
  { descricao: "INSS", modulo: "M2_2", tipo: "PERCENTUAL", valor: "20.00" },
  { descricao: "FGTS", modulo: "M2_2", tipo: "PERCENTUAL", valor: "8.00" },
  { descricao: "Salário-educação", modulo: "M2_2", tipo: "PERCENTUAL", valor: "2.50" },
  { descricao: "Vale-transporte", modulo: "M2_3", tipo: "VALOR", valor: "198.00" },
  { descricao: "Auxílio-alimentação", modulo: "M2_3", tipo: "VALOR", valor: "550.00" },
  { descricao: "Aviso prévio indenizado", modulo: "M3", tipo: "PERCENTUAL", valor: "0.42" },
  { descricao: "Substituto nas ausências legais", modulo: "M4", tipo: "PERCENTUAL", valor: "1.75" },
  { descricao: "Uniformes", modulo: "M5", tipo: "VALOR", valor: "45.00" },
  { descricao: "Materiais de limpeza", modulo: "M5", tipo: "VALOR", valor: "120.00" },
  { descricao: "Custos indiretos", modulo: "M6_CI", tipo: "PERCENTUAL", valor: "3.00" },
  { descricao: "Lucro", modulo: "M6_LUCRO", tipo: "PERCENTUAL", valor: "5.00" },
  { descricao: "PIS", modulo: "M6_TRIBUTOS", tipo: "PERCENTUAL", valor: "1.65" },
  { descricao: "COFINS", modulo: "M6_TRIBUTOS", tipo: "PERCENTUAL", valor: "7.60" },
  { descricao: "ISS", modulo: "M6_TRIBUTOS", tipo: "PERCENTUAL", valor: "5.00" },
  { total: "Valor mensal do posto", valor: "4321.98" },
];

async function pdfFicticio() {
  const doc = await PDFDocument.create();
  const fonte = await doc.embedFont(StandardFonts.Helvetica);
  const negrito = await doc.embedFont(StandardFonts.HelveticaBold);
  const pag = doc.addPage([595, 842]);
  let y = 800;
  pag.drawText("PLANILHA DE CUSTOS E FORMACAO DE PRECOS (FICTICIA)", { x: 40, y, size: 12, font: negrito });
  y -= 18;
  pag.drawText("Contrato FIC-0001/2026 - Posto: Servente de limpeza (44 h) - Quantidade: 10", { x: 40, y, size: 9, font: fonte });
  y -= 24;
  for (const l of LINHAS) {
    const total = "total" in l;
    const desc = total ? l.total : l.descricao;
    const mod = total ? "" : l.modulo.replace("_", ".").replace("M6.CI", "M6").replace("M6.LUCRO", "M6").replace("M6.TRIBUTOS", "M6");
    const valor = total || l.tipo === "VALOR" ? `R$ ${l.valor.replace(".", ",")}` : `${l.valor.replace(".", ",")}%`;
    const f = total ? negrito : fonte;
    pag.drawText(mod, { x: 40, y, size: 9, font: f });
    pag.drawText(desc.normalize("NFD").replace(/[̀-ͯ]/g, ""), { x: 90, y, size: 9, font: f });
    pag.drawText(valor, { x: 460, y, size: 9, font: f });
    y -= 16;
  }
  return Buffer.from(await doc.save());
}

async function main() {
  const email = `avaliacao-planilha-${Date.now()}@exemplo.local`;
  const u = await db.usuario.create({
    data: { nome: "Avaliação (fictícia)", email, membros: { create: { papel: "DONO", conta: { create: { nome: "Avaliação da leitura de planilha (fictícia)", plano: "CARTEIRA" } } } } },
    include: { membros: true },
  });
  const contaId = u.membros[0].contaId;
  try {
    const inicio = Date.now();
    const r = await lerPlanilhaPdf(await pdfFicticio(), { contaId, usuarioId: u.id, plano: "CARTEIRA" });
    const lidas = r.postos.flatMap((p) => p.linhas);
    const esperadas = LINHAS.filter((l): l is Esperada => !("total" in l));
    const usadas = new Set<number>();
    let acertos = 0;
    const problemas: string[] = [];
    for (const e of esperadas) {
      const i = lidas.findIndex((l, k) => !usadas.has(k) && Number(l.valor) === Number(e.valor));
      if (i < 0) {
        problemas.push(`OMISSAO ${e.descricao}: esperado ${e.valor}`);
        continue;
      }
      usadas.add(i);
      const l = lidas[i];
      if (l.modulo !== e.modulo || l.tipo !== e.tipo) problemas.push(`ERRO ${e.descricao}: lido ${l.modulo}/${l.tipo} (${l.confianca}); esperado ${e.modulo}/${e.tipo}`);
      else acertos++;
    }
    lidas.forEach((l, k) => !usadas.has(k) && problemas.push(`A MAIS "${l.descricao}" = ${l.valor} (${l.confianca})`));
    console.log(`acertos ${acertos} de ${esperadas.length} · ${problemas.length} apontamentos · ${((Date.now() - inicio) / 1000).toFixed(1)} s`);
    for (const p of problemas) console.log("  " + p);
    const uso = await db.usoIa.findMany({ where: { contaId }, select: { custoRealUsd: true } });
    console.log(`custo: US$ ${uso.reduce((s, x) => s + Number(x.custoRealUsd ?? 0), 0).toFixed(4)}`);
  } finally {
    await db.usoIa.deleteMany({ where: { contaId } });
    await db.conta.delete({ where: { id: contaId } });
    await db.usuario.delete({ where: { id: u.id } });
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error("FALHOU:", (e as Error).message);
  process.exitCode = 1;
});

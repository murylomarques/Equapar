import { afterAll, beforeAll, describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { db } from "./db";
import { memoriaPdf, oficioDocx, oficioPdf, pacoteZip, planilhaXlsx } from "./documentos";
import { textoDoPdf } from "./pdf-texto";
import { hashCalculo, MARCA_RASCUNHO, versaoFinalValida } from "./pedido-regras";
import { validarDocumentoFinal } from "./pedido-final";
import type { PlanilhaCustos } from "./calculo/tipos";

// Homologação: documento não aprovado sai marcado como RASCUNHO dentro do arquivo; aprovado sai limpo;
// rascunho alterado depois da aprovação volta a ser RASCUNHO e o final é recusado.
// Precisa do PostgreSQL (npm run test:db). Cria e apaga só o próprio pedido (dados fictícios do seed).
let pedidoId = "";
let contaId = "";

const ler = () => db.pedido.findUniqueOrThrow({ where: { id: pedidoId }, include: { documentos: true } });

async function aprovar() {
  const p = await ler();
  const hash = hashCalculo(p);
  const v = await db.memoriaVersao.create({ data: { pedidoId, numero: (p.memoriaVersaoAtual ?? 0) + 1, hash, snapshot: {}, aprovadoPorNome: "Teste", aprovadoEm: new Date() } });
  await db.pedido.update({ where: { id: pedidoId }, data: { memoriaAprovadaEm: new Date(), memoriaAprovadaPor: "Teste", hashCalculo: hash, memoriaVersaoAtual: v.numero, memoriaVersaoAprovadaId: v.id } });
}

async function textoXlsx(buf: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const abas: string[] = [];
  wb.eachSheet((ws) => abas.push(String(ws.getRow(1).getCell(1).value ?? "")));
  return abas;
}

beforeAll(async () => {
  const base = await db.pedido.findFirst({
    where: { planilhaAntes: { not: undefined }, gatilho: { not: "JORNADA_EC141" }, contrato: { empresa: { exemplo: true, conta: { demo: false, tipo: "EMPRESA" } } } },
    include: { contrato: { include: { empresa: true } } },
  });
  if (!base?.planilhaAntes || !base.planilhaAgora) throw new Error("Rode o seed: falta um pedido de exemplo com planilha.");
  contaId = base.contrato.empresa.contaId;
  const p = await db.pedido.create({
    data: {
      contratoId: base.contratoId,
      convencaoId: base.convencaoId,
      gatilho: base.gatilho,
      estado: "EM_ANALISE",
      dataBase: base.dataBase,
      dataReferencia: base.dataReferencia,
      planilhaAntes: base.planilhaAntes as never,
      planilhaAgora: base.planilhaAgora as never,
      passoAtual: 5,
    },
  });
  pedidoId = p.id;
});

afterAll(async () => {
  if (pedidoId) await db.pedido.delete({ where: { id: pedidoId } });
  await db.$disconnect();
});

describe("documentos sem aprovação saem como RASCUNHO dentro do arquivo", () => {
  it("memória não aprovada: marca em todas as páginas e sem selo de aprovada", async () => {
    expect(versaoFinalValida(await ler())).toBe(false);
    const buf = await memoriaPdf(pedidoId, contaId);
    const txt = await textoDoPdf(buf);
    expect(txt).toContain("RASCUNHO");
    expect(txt).not.toContain("MEMÓRIA APROVADA");
    expect(txt).toContain("Não protocole este documento");
    const { PDFDocument } = await import("pdf-lib");
    const paginas = (await PDFDocument.load(buf)).getPageCount();
    expect(txt.split("NÃO APROVADO").length - 1).toBeGreaterThanOrEqual(paginas); // ao menos uma marca por página
  });
  it("ofício (PDF e Word) e planilha não aprovados levam a marca", async () => {
    expect(await textoDoPdf(await oficioPdf(pedidoId, contaId))).toContain("NÃO APROVADO");
    const z = await JSZip.loadAsync(await oficioDocx(pedidoId, contaId));
    expect(await z.file("word/document.xml")!.async("string")).toContain(MARCA_RASCUNHO);
    const cabecalhos = Object.keys(z.files).filter((n) => /word\/header\d*\.xml/.test(n));
    expect(cabecalhos.length).toBeGreaterThan(0);
    expect(await z.file(cabecalhos[0])!.async("string")).toContain(MARCA_RASCUNHO);
    const abas = await textoXlsx(await planilhaXlsx(pedidoId, contaId));
    expect(abas.length).toBeGreaterThan(0);
    for (const a of abas) expect(a).toContain(MARCA_RASCUNHO);
  });
  it("pacote rascunho: todo arquivo de dentro leva RASCUNHO no nome; o final é recusado", async () => {
    const z = await JSZip.loadAsync(await pacoteZip(pedidoId, contaId, { rascunho: true }));
    const nomes = Object.keys(z.files);
    expect(nomes.length).toBeGreaterThan(0);
    for (const n of nomes) expect(n.startsWith("RASCUNHO-")).toBe(true);
    await expect(validarDocumentoFinal(await ler())).rejects.toThrow(/não foi aprovada/);
  });
});

describe("memória aprovada e depois rascunho alterado", () => {
  it("aprovada: documentos sem marca de rascunho e com selo de aprovada", async () => {
    await aprovar();
    expect(versaoFinalValida(await ler())).toBe(true);
    const txt = await textoDoPdf(await memoriaPdf(pedidoId, contaId));
    expect(txt).toContain("MEMÓRIA APROVADA");
    expect(txt).not.toContain("NÃO APROVADO");
    expect(await textoDoPdf(await oficioPdf(pedidoId, contaId))).not.toContain("NÃO APROVADO");
    for (const a of await textoXlsx(await planilhaXlsx(pedidoId, contaId))) expect(a).not.toContain("RASCUNHO");
  });
  it("planilha alterada depois da aprovação: volta a RASCUNHO e o final é recusado", async () => {
    const p = await ler();
    const pl = structuredClone(p.planilhaAgora) as unknown as PlanilhaCustos;
    const linha = pl.tipos[0].linhas.find((l) => l.tipo === "VALOR")!;
    linha.valor = String(Number(linha.valor) + 10);
    // grava direto no banco, sem passar pela ação que desfaz a aprovação: simula um dado não aprovado
    await db.pedido.update({ where: { id: pedidoId }, data: { planilhaAgora: pl as never } });
    expect(versaoFinalValida(await ler())).toBe(false);
    const txt = await textoDoPdf(await memoriaPdf(pedidoId, contaId));
    expect(txt).toContain("NÃO APROVADO");
    expect(txt).not.toContain("MEMÓRIA APROVADA");
    await expect(validarDocumentoFinal(await ler())).rejects.toThrow();
  });
  it("data-base alterada depois da aprovação: volta a RASCUNHO", async () => {
    await aprovar(); // aprova a versão com a planilha alterada (nova versão, nova assinatura)
    expect(versaoFinalValida(await ler())).toBe(true);
    const p = await ler();
    await db.pedido.update({ where: { id: pedidoId }, data: { dataBase: new Date(p.dataBase!.getTime() - 31 * 86400000) } });
    expect(versaoFinalValida(await ler())).toBe(false);
    expect(await textoDoPdf(await oficioPdf(pedidoId, contaId))).toContain("NÃO APROVADO");
  });
});

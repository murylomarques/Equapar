import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CheckCircle2, FileSpreadsheet, FileText } from "lucide-react";
import { contexto, pedidoDaConta, podeNaConta } from "@/lib/auth";
import { db } from "@/lib/db";
import { brl, pct } from "@/lib/calculo/motor";
import type { PlanilhaCustos } from "@/lib/calculo/tipos";
import { calcularPedido, NOME_GATILHO, situacaoChecklist } from "@/lib/pedido";
import { data, dataLocal, paraInputData, hojeUTC, plural } from "@/lib/format";
import { FONTES } from "@/lib/prazos";
import { convencoesParaForm } from "@/lib/dto";
import { FormAcao } from "@/components/form-acao";
import { BotaoEnvio } from "@/components/botao-envio";
import { FonteRegra } from "@/components/fonte-regra";
import { SeloSimples } from "@/components/selo";
import { AreaArquivo } from "@/components/ui/arquivo";
import { CampoData, CampoDinheiro, CampoInteiro, CampoSelect, CampoTexto, Combobox, RadiosCartao, TextoLongo } from "@/components/ui/campos";
import {
  JORNADA,
  NOME_CENARIO,
  NOME_ENQUADRAMENTO,
  acompanha,
  divisorMensal,
  enquadramentoSugerido,
  etapasJornada,
  explicarInicio,
  fatorTexto,
  horasReduzidas,
  pendenciasDoCenario,
  planilhaDoCenario,
  variacaoHoraPct,
  type Cenario,
  type Enquadramento,
} from "@/lib/jornada";
import { Alerta, Termo } from "@/components/ui/estrutura";
import { aprovacaoValida } from "@/lib/pedido-regras";
import { NOME_CONTAR_ATE, NOME_MES_INCOMPLETO } from "@/lib/pedido";
import { CabecalhoPedido } from "../../cabecalho";
import { EditorPlanilha } from "../../../editor-planilha";
import { anexarDocumentoPedido, comprarPacoteJornada, concluirPasso2, concluirPasso3, concluirPasso4, enviarPlanilha, gerarPedido, marcarItem, resolverPendenciaPlanilha, salvarPasso1, usarModelo } from "../../../acoes";
import { bloqueioGerar, type Bloqueio } from "@/lib/acesso-plano";
import { pacoteJornadaPendente } from "@/lib/cobranca-servidor";
import { Contato } from "@/components/contato";
import type { LinhaNaoLida } from "@/lib/planilha-import";
import { revisaoEspecialistaAtiva } from "@/lib/revisao";
import { DICAS_PASSO, mostrarDica } from "@/lib/dicas";
import type { SugestoesConvencao } from "@/lib/sugestoes-convencao";
import { ConvencaoIa } from "./convencao-ia";
import { dispensarDica } from "../../../../acoes";
import { Lightbulb } from "lucide-react";
import { jornadaEmSimulacao, jornadaVisivelPara, MARCA_SIMULACAO_JORNADA } from "@/lib/jornada-acesso";
import { iaEmTeste, iaPara } from "@/lib/ia-acesso";
import { RetroativoCompetenciasEditor } from "../../../retroativo-competencias-editor";
import type { CompetenciaRetroativo } from "@/lib/retroativo-competencias";

export const metadata: Metadata = { title: "Pedido de repactuação | Equapar" };

export default async function Passo({ params }: { params: Promise<{ id: string; n: string }> }) {
  const ctx = await contexto();
  const { id, n: nTxt } = await params;
  const n = Number(nTxt);
  if (!(n >= 1 && n <= 5)) notFound();
  const p = await pedidoDaConta(ctx, id);
  if (!["EM_ANALISE", "CALCULO_VALIDADO"].includes(p.estado)) redirect(`/app/pedidos/${p.id}/pronto`);
  if (n > p.passoAtual) redirect(`/app/pedidos/${p.id}/passo/${p.passoAtual}`);
  const leitura = !podeNaConta(ctx, "editar_pedidos");
  // plano obrigatório (29/11/2026): o passo 5 mostra antes do clique o que falta para gerar (plano, Piloto, pacote da jornada)
  const bloqueio = n === 5 ? await bloqueioGerar(ctx, { id: p.id, gatilho: p.gatilho, contrato: { id: p.contratoId, postos: p.contrato.postos } }) : null;
  const pacotePendente = bloqueio?.motivo === "PACOTE_JORNADA" ? await pacoteJornadaPendente(ctx.conta.id, p.contratoId) : null;

  return (
    <>
      <CabecalhoPedido pedido={p} passo={n} podeEditar={!leitura} />
      {leitura && (
        <Alerta tipo="info" className="mb-16">
          Seu papel é só de leitura: você vê o pedido, mas não altera.
        </Alerta>
      )}
      {/* D0: marca de simulação em toda tela do pedido da jornada enquanto a chave mestra está desligada */}
      {p.gatilho === "JORNADA_EC141" && jornadaEmSimulacao() && <Alerta tipo="erro" className="mb-16" titulo={MARCA_SIMULACAO_JORNADA} />}
      <DicaPasso contaId={ctx.conta.id} dispensadas={ctx.conta.dicasDispensadas} passo={n} />
      <div className="passo-conteudo">
        {n === 1 && <Passo1 p={p} contaId={ctx.conta.id} leitura={leitura} verJornada={jornadaVisivelPara(ctx.usuario.email)} />}
        {n === 2 && <Passo2 p={p} leitura={leitura} iaPlanilha={iaPara("PLANILHA", ctx.usuario.email, ctx.conta.plano)} />}
        {n === 3 && <Passo3 p={p} leitura={leitura} iaConvencao={iaPara("CONVENCAO", ctx.usuario.email, ctx.conta.plano)} />}
        {n === 4 && <Passo4 p={p} leitura={leitura} />}
        {n === 5 && (
          <Passo5
            p={p}
            leitura={leitura}
            podeAprovar={podeNaConta(ctx, "aprovar_memoria")}
            bloqueio={bloqueio}
            pacoteLink={pacotePendente?.linkPagamento ?? null}
            dono={podeNaConta(ctx, "gerenciar_conta")}
          />
        )}
      </div>
    </>
  );
}

type P = Awaited<ReturnType<typeof pedidoDaConta>>;

/** 5.4: dica curta do passo no primeiro pedido da conta, com o pedido de exemplo ao lado. */
async function DicaPasso({ contaId, dispensadas, passo }: { contaId: string; dispensadas: unknown; passo: number }) {
  const gerados = await db.pedido.count({ where: { contrato: { empresa: { contaId } }, geradoEm: { not: null } } });
  if (!mostrarDica(passo, gerados, dispensadas)) return null;
  return (
    <div className="dica-passo" role="note" aria-label="Dica do passo">
      <Lightbulb size={18} strokeWidth={1.5} aria-hidden />
      <p className="mb-0">
        {DICAS_PASSO[passo]}{" "}
        <a href="/app/pedido-exemplo" target="_blank" rel="noopener">
          Ver um pedido pronto de exemplo
        </a>
      </p>
      <FormAcao action={dispensarDica} semToast>
        <input type="hidden" name="passo" value={passo} />
        <BotaoEnvio className="btn btn-discreto btn-pequeno" pendente="Dispensando…">
          Entendi, não mostrar mais
        </BotaoEnvio>
      </FormAcao>
    </div>
  );
}

function Rodape({ voltar, continuar = "Continuar", leitura, salvandoAntes }: { voltar?: string; continuar?: string; leitura: boolean; salvandoAntes?: boolean }) {
  return (
    <div className="rodape-assistente">
      {voltar ? (
        <Link href={voltar} className="btn">
          Voltar
        </Link>
      ) : (
        <span />
      )}
      {!leitura && <BotaoEnvio pendente={salvandoAntes ? "Salvando…" : undefined}>{continuar}</BotaoEnvio>}
    </div>
  );
}

async function Passo1({ p, contaId, leitura, verJornada }: { p: P; contaId: string; leitura: boolean; verJornada: boolean }) {
  const convs = await db.convencao.findMany({ where: { contaId }, orderBy: { ano: "desc" } });
  const usamConvencao = p.convencaoId ? await db.contrato.count({ where: { convencaoId: p.convencaoId } }) : 0;
  return (
    <div className="cartao" style={{ maxWidth: 760 }}>
      <h2>O que mudou?</h2>
      <FormAcao action={salvarPasso1} semToast className="form-passo1">
        <input type="hidden" name="pedidoId" value={p.id} />
        <fieldset disabled={leitura} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <RadiosCartao
            nome="gatilho"
            legenda="Motivo do pedido"
            valorInicial={p.gatilho}
            opcoes={[
              { valor: "NOVA_CONVENCAO", titulo: NOME_GATILHO.NOVA_CONVENCAO, descricao: "O caso mais comum: novos pisos e benefícios da categoria." },
              { valor: "ACORDO_DISSIDIO", titulo: NOME_GATILHO.ACORDO_DISSIDIO, descricao: "Acordo coletivo ou sentença de dissídio." },
              { valor: "OUTRO_CUSTO", titulo: NOME_GATILHO.OUTRO_CUSTO, descricao: "Outra mudança de custo que precisa ser explicada." },
              // D0: a jornada só aparece para quem pode ver (chave mestra ou PAINEL_EMAILS)
              ...(verJornada ? [{ valor: "JORNADA_EC141", titulo: NOME_GATILHO.JORNADA_EC141, descricao: "Redução da jornada semanal para 42 e depois 40 horas. Pedido de reequilíbrio por aditivo." }] : []),
            ]}
          />
          <fieldset className="so-jornada" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <legend className="rotulo">Dados da jornada</legend>
            <Alerta tipo="info" className="mb-16">
              Datas gerais: 42 horas a partir de {data(JORNADA.inicio42())} e 40 horas a partir de {data(JORNADA.inicio40())}. Nos contratos públicos, o prazo para o aditivo depende do enquadramento do contrato
              {JORNADA.liminarVigente() ? ` (decisão cautelar do STF, ainda provisória: contratos vigentes até ${data(JORNADA.prazoAditivo())})` : ""}. O segundo repouso semanal vale desde{" "}
              {data(JORNADA.inicio42())}.{" "}
              <a href={JORNADA.fonte.url} target="_blank" rel="noreferrer">
                Fonte
              </a>
            </Alerta>
            {/* A1: o prazo do aditivo depende do enquadramento (não existe prazo universal) */}
            <CampoSelect
              nome="jornadaEnquadramento"
              rotulo="Enquadramento do contrato"
              valorInicial={p.jornadaEnquadramento ?? enquadramentoSugerido(p.contrato.vigenciaInicio) ?? "VIGENTE_NA_EC"}
              opcoes={(Object.keys(NOME_ENQUADRAMENTO) as Enquadramento[]).map((k) => ({ valor: k, rotulo: NOME_ENQUADRAMENTO[k] }))}
              ajuda={`Licitação em andamento: 180 dias da assinatura. Sem transição: datas gerais.${p.jornadaEnquadramento ? "" : ` Sugestão pelo início do contrato (${data(p.contrato.vigenciaInicio)}); confira.`}`}
            />
            {p.jornadaEnquadramento && p.jornadaAntes && (
              <p className="ajuda-texto">
                {explicarInicio(p.jornadaDepois === 40 ? "42-40" : "44-42", p.jornadaEnquadramento as Enquadramento, { dataAditivo: p.jornadaDataAditivo, assinatura: p.jornadaAssinaturaContrato })}
              </p>
            )}
            {/* D3: a etapa vale pela data; 44 → 40 num só aditivo fica fora */}
            <div className="linha-form">
              <CampoSelect
                nome="etapa"
                rotulo="Etapa da jornada"
                valorInicial={p.jornadaDepois === 40 ? "42-40" : "44-42"}
                opcoes={etapasJornada().map((e) => ({ valor: e.id, rotulo: `De ${e.antes} para ${e.depois} horas (a partir de ${data(e.inicio)})` }))}
              />
              <CampoInteiro
                nome="horasCobertura"
                rotulo="Horas de cobertura por posto (por semana)"
                valorInicial={p.horasCobertura != null ? Number(p.horasCobertura) : 44}
                ajuda="Quantas horas por semana o contrato exige em cada posto."
              />
            </div>
            {/* A2: as datas ficam separadas (exigibilidade, custos, protocolo, aditivo, efeitos pleiteados e reconhecidos) */}
            <div className="linha-form">
              <CampoData
                nome="jornadaAssinaturaContrato"
                rotulo="Assinatura do contrato"
                opcional
                valorInicial={paraInputData(p.jornadaAssinaturaContrato ?? p.contrato.vigenciaInicio)}
                mostrarRelativo={false}
                ajuda="Usada no prazo de 180 dias da licitação em andamento."
              />
              <CampoData
                nome="jornadaDataAditivo"
                rotulo="Data do aditivo"
                opcional
                valorInicial={p.jornadaDataAditivo ? paraInputData(p.jornadaDataAditivo) : null}
                mostrarRelativo={false}
                ajuda="Quando o aditivo for formalizado. Em branco: ainda não foi."
              />
            </div>
            <div className="linha-form">
              <CampoData
                nome="jornadaAlteracaoCustos"
                rotulo="Quando os custos mudaram"
                opcional
                valorInicial={p.jornadaAlteracaoCustos ? paraInputData(p.jornadaAlteracaoCustos) : null}
                mostrarRelativo={false}
                ajuda="A data em que a empresa passou a ter o custo novo (escalas, contratações)."
              />
              <CampoData
                nome="jornadaInicioEfeitos"
                rotulo="Efeitos financeiros pedidos a partir de"
                opcional
                valorInicial={p.jornadaInicioEfeitos ? paraInputData(p.jornadaInicioEfeitos) : null}
                mostrarRelativo={false}
                ajuda="Em branco: a data calculada pela regra do enquadramento. A diferença conta a partir dela."
              />
            </div>
          </fieldset>
          <div className="so-convencao">
          <Combobox
            nome="convencaoId"
            rotulo="Convenção coletiva"
            valorInicial={p.convencaoId ?? p.contrato.convencaoId}
            opcoes={convencoesParaForm(convs).map((c) => ({ valor: c.id, rotulo: c.nome, detalhe: c.detalhe }))}
            vazio="Nenhuma convenção com esse nome."
            ajuda={
              <>
                Não está na lista? <Link href="/app/convencoes">Cadastre a convenção nova</Link>.
              </>
            }
          />
          <div className="linha-form">
            <CampoData
              nome="dataBase"
              rotulo="Data-base"
              valorInicial={p.dataBase ? paraInputData(p.dataBase) : null}
              mostrarRelativo={false}
              ajuda="Início dos efeitos financeiros: a diferença conta a partir dela."
            />
            <CampoData
              nome="dataDeposito"
              rotulo="Data do depósito da convenção"
              valorInicial={p.dataDeposito ? paraInputData(p.dataDeposito) : p.convencao?.dataDeposito ? paraInputData(p.convencao.dataDeposito) : null}
              mostrarRelativo={false}
              ajuda="A convenção precisa estar depositada no Ministério do Trabalho, pelo sistema Mediador."
            />
          </div>
          {p.convencao?.dataDeposito && (
            <label className="check mb-16">
              <input type="checkbox" name="atualizarConvencao" disabled={leitura} />
              <span>
                Se a data de depósito for diferente da registrada na convenção ({data(p.convencao.dataDeposito)}), atualizar também a convenção para {plural(usamConvencao, "o contrato que a usa", `os ${usamConvencao} contratos que a usam`, false)}
                <span className="ajuda-texto" style={{ display: "block" }}>
                  Sem marcar, a data fica só neste pedido.
                </span>
              </span>
            </label>
          )}
          </div>
          <div className="mt-8">
            <TextoLongo
              nome="descricaoGatilho"
              rotulo={
                <>
                  Descrição <span className="opcional">(obrigatória quando o motivo for “Outro custo”)</span>
                </>
              }
              valorInicial={p.descricaoGatilho}
              limite={500}
            />
          </div>
        </fieldset>
        <Rodape leitura={leitura} />
      </FormAcao>
    </div>
  );
}

const AVISO_REFAZER = "A planilha nova do passo 3 será refeita a partir desta. As alterações do passo 3 serão perdidas.";

function Passo2({ p, leitura, iaPlanilha }: { p: P; leitura: boolean; iaPlanilha: boolean }) {
  const naoLidas = (p.linhasNaoLidas as LinhaNaoLida[] | null) ?? [];
  // C1: trocar a planilha atual refaz a planilha nova do passo 3
  const temNova = !!p.planilhaAgora;
  const refazer = temNova ? { titulo: "Trocar a planilha atual?", texto: AVISO_REFAZER, confirmar: "Trocar e refazer o passo 3", perigo: true } : undefined;
  return (
    <div className="pilha" style={{ gap: 24 }}>
      {temNova && !leitura && (
        <Alerta tipo="atencao" titulo="Este pedido já tem a planilha nova do passo 3">
          Se você trocar a planilha atual, a planilha nova será refeita a partir dela e as alterações do passo 3 serão perdidas.{" "}
          <a href={`/api/pedidos/${p.id}/arquivos/planilha.xlsx`}>Baixar a planilha nova antes (Excel)</a>
        </Alerta>
      )}
      {!leitura && (
        <div className="grade-2">
          <div className="cartao">
            <h2>Planilha de custos atual</h2>
            <p className="secundario">A da proposta ou a do último apostilamento. A Equapar lê as linhas e pede confirmação só do que não entendeu.</p>
            <FormAcao action={enviarPlanilha} confirmar={refazer}>
              <input type="hidden" name="pedidoId" value={p.id} />
              {temNova && <input type="hidden" name="refazerPlanilhaNova" value="1" />}
              <AreaArquivo tipos={iaPlanilha ? ["excel", "pdf"] : ["excel"]} enviarAoEscolher textoEnviando="Lendo a planilha…" />
              {iaPlanilha && iaEmTeste("PLANILHA") && <span className="selo selo-ambar mt-8">Leitura de PDF com IA: em teste</span>}
            </FormAcao>
          </div>
          <div className="cartao">
            <h2>Sem a planilha em arquivo?</h2>
            <p className="secundario">Comece do modelo da IN 05/2017 e digite os números da proposta. Nenhum valor vem preenchido.</p>
            <FormAcao
              action={usarModelo}
              confirmar={
                p.planilhaAntes
                  ? {
                      titulo: "Trocar a planilha atual pelo modelo em branco?",
                      texto: temNova ? `As linhas digitadas até agora serão substituídas. ${AVISO_REFAZER}` : "As linhas digitadas até agora serão substituídas.",
                      confirmar: "Usar o modelo",
                      perigo: true,
                    }
                  : undefined
              }
            >
              <input type="hidden" name="pedidoId" value={p.id} />
              {temNova && <input type="hidden" name="refazerPlanilhaNova" value="1" />}
              <BotaoEnvio className="btn">Começar do modelo em branco</BotaoEnvio>
            </FormAcao>
          </div>
        </div>
      )}
      {naoLidas.length > 0 && (
        <Alerta tipo="atencao" titulo="Pendências persistidas da importação">
          <ul className="lista-limpa pilha-8" style={{ margin: "6px 0 0" }}>
            {naoLidas.map((l) => (
              <li key={l.id} className="cartao-linha">
                <strong>{l.texto}</strong>
                <div>{l.numero ? `${l.numero.replace(".", ",")} · ` : ""}{l.motivo}</div>
                <div className="legenda">
                  {l.aba ?? l.posto}{l.linha ? ` · linha ${l.linha}` : ""}{l.celula ? ` · célula ${l.celula}` : ""}
                  {l.conteudoOriginal ? ` · original: ${l.conteudoOriginal}` : ""}
                  {l.tipoOriginal ? ` · tipo: ${l.tipoOriginal}` : ""}
                </div>
                {l.status && l.status !== "PENDENTE" ? (
                  <p className="mb-0 mt-8"><SeloSimples texto={l.status === "CORRIGIDA" ? "Corrigida" : "Justificada"} tom="verde" icone="check" /> {l.decisao}</p>
                ) : !leitura ? (
                  <FormAcao action={resolverPendenciaPlanilha} className="mt-8">
                    <input type="hidden" name="pedidoId" value={p.id} />
                    <input type="hidden" name="pendenciaId" value={l.id} />
                    <label>
                      Decisão
                      <select name="status" defaultValue="CORRIGIDA">
                        <option value="CORRIGIDA">Corrigi na planilha acima</option>
                        <option value="JUSTIFICADA">Linha inaplicável</option>
                      </select>
                    </label>
                    <label>
                      Correção ou justificativa
                      <input name="decisao" required maxLength={1000} placeholder="Explique o que foi corrigido ou por que a linha não se aplica" />
                    </label>
                    <BotaoEnvio className="btn btn-pequeno">Registrar decisão</BotaoEnvio>
                  </FormAcao>
                ) : null}
              </li>
            ))}
          </ul>
          <p className="legenda mb-0 mt-8">Pendências impeditivas precisam de correção ou justificativa antes da aprovação.</p>
        </Alerta>
      )}
      {p.planilhaAntes ? (
        <EditorPlanilha key={p.atualizadoEm.getTime()} pedidoId={p.id} qual="antes" inicial={p.planilhaAntes as unknown as PlanilhaCustos} somenteLeitura={leitura} />
      ) : (
        <p className="secundario">Envie a planilha ou comece do modelo para continuar.</p>
      )}
      <FormAcao action={concluirPasso2} semToast esperarSalvamento>
        <input type="hidden" name="pedidoId" value={p.id} />
        <Rodape voltar={`/app/pedidos/${p.id}/passo/1`} leitura={leitura} salvandoAntes />
      </FormAcao>
    </div>
  );
}

/** Campo numérico solto, ligado ao formulário do passo 3 (os dados de cada posto vão junto com a escolha do cenário). */
function NumPosto({ nome, rotulo, valor, passo = "1" }: { nome: string; rotulo: string; valor?: number; passo?: string }) {
  return (
    <label className="pilha" style={{ gap: 4, minWidth: 0 }}>
      <span className="legenda">{rotulo}</span>
      <input type="number" inputMode="decimal" min="0" step={passo} name={nome} defaultValue={valor ?? ""} form="form-passo3" className="tnum" style={{ width: "100%" }} />
    </label>
  );
}

/**
 * Parecer de 28/11/2026 (A4): três cenários, com o dimensionamento real de cada posto informado pela empresa.
 * 44/42 e 44/40 são só referência; nada é presumido como aumento. A diferença pode ser positiva, negativa ou zero.
 */
function CenariosJornada({ p, leitura }: { p: P; leitura: boolean }) {
  const antes = p.jornadaAntes ?? 44;
  const depois = p.jornadaDepois ?? 42;
  const cobertura = Number(p.horasCobertura ?? 44);
  const atual = p.planilhaAntes as unknown as PlanilhaCustos;
  const ref = p.dataReferencia ?? hojeUTC();
  const cen = (c: Cenario) => calcularPedido({ ...p, dataReferencia: ref, planilhaAgora: planilhaDoCenario(atual, c, antes, depois) as never });
  const linhasM5 = atual.tipos.flatMap((posto) => posto.linhas.filter((l) => l.modulo === "M5" && l.tipo === "VALOR").map((l) => ({ posto, l })));
  const pendReorganizar = pendenciasDoCenario(atual, "REORGANIZAR_ESCALAS");
  const linha = (rot: string, v: React.ReactNode) => (
    <div className="entre">
      <span className="secundario">{rot}</span>
      <strong className="num">{v}</strong>
    </div>
  );
  const textos: Record<Cenario, string> = {
    MANTER_HORAS: `O órgão continua recebendo ${cobertura} horas por semana em cada posto. A empresa redimensiona empregados, escalas e substituições para manter a cobertura.`,
    REDUZIR_HORAS: `Proposta de redução para ${horasReduzidas(cobertura, antes, depois).toString().replace(".", ",")} horas por semana em cada posto, a negociar com o órgão. O preço mensal não é garantido.`,
    REORGANIZAR_ESCALAS: "Alternativa de escalas compatível com a nova jornada e o instrumento coletivo, com o número de empregados que a empresa informar em cada posto.",
  };
  return (
    <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }} disabled={leitura}>
      {/* A4: o cálculo é por tipo de posto, com os dados reais da empresa */}
      <details className="cartao mb-16" open>
        <summary style={{ cursor: "pointer" }}>
          <strong>Dados de cada posto</strong>
        </summary>
        <p className="ajuda-texto mt-8">
          Em branco, o cálculo usa a proporção das jornadas ({antes} ÷ {depois} = {fatorTexto(antes, depois)}) só como referência. Postos de {depois} horas ou menos não mudam. Na 12x36, entram as horas que passam da média
          semanal (Decreto 13.173/2026), salvo compensação prevista no instrumento coletivo. Vale-transporte e alimentação seguem os dias trabalhados que você informar. O segundo repouso já está no salário mensal: não é somado de novo.
        </p>
        <div className="pilha mt-8" style={{ gap: 16 }}>
          {atual.tipos.map((t) => {
            const j = t.jornada ?? {};
            const id = (k: string) => `j:${t.id}:${k}`;
            return (
              <div key={t.id} className="pilha" style={{ gap: 8 }}>
                <strong>{t.nome}</strong>
                <div className="grade-4" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
                  <label className="pilha" style={{ gap: 4 }}>
                    <span className="legenda">Jornada do posto hoje</span>
                    <select name={id("semanal")} defaultValue={j.escala12x36 ? "12X36" : String(j.semanal ?? antes)} form="form-passo3">
                      {[44, 43, 42, 40, 36, 30].map((h) => (
                        <option key={h} value={h}>
                          {h} h por semana
                        </option>
                      ))}
                      <option value="12X36">12x36</option>
                    </select>
                  </label>
                  <NumPosto nome={id("empregadosAntes")} rotulo="Empregados por posto hoje" valor={j.empregadosAntes} passo="0.01" />
                  <NumPosto nome={id("empregadosDepois")} rotulo="Empregados por posto depois" valor={j.empregadosDepois} passo="0.01" />
                  <NumPosto nome={id("diasAntes")} rotulo="Dias trabalhados no mês hoje" valor={j.diasAntes} />
                  <NumPosto nome={id("diasDepois")} rotulo="Dias trabalhados no mês depois" valor={j.diasDepois} />
                  <NumPosto nome={id("adicionalHePct")} rotulo="12x36: adicional de hora extra (%)" valor={j.adicionalHePct} />
                  <NumPosto nome={id("divisor")} rotulo="Divisor da convenção (se mais favorável)" valor={j.divisor} />
                </div>
                <label className="check">
                  <input type="checkbox" name={id("compensar12x36")} defaultChecked={!!j.compensar12x36} form="form-passo3" />
                  <span>12x36: o excedente é compensado em folgas (sem custo), pelo instrumento coletivo</span>
                </label>
              </div>
            );
          })}
        </div>
        <input type="hidden" name="jornadaPostosEditado" value="1" form="form-passo3" />
        <p className="legenda mt-8">Mudou algum dado? Salve para recalcular os cenários abaixo.</p>
      </details>

      <p className="rotulo mb-8" id="titulo-cenarios">
        Escolha o cenário deste pedido (nenhum vem marcado)
      </p>
      <div role="radiogroup" aria-labelledby="titulo-cenarios" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 16 }}>
        {(["MANTER_HORAS", "REDUZIR_HORAS", "REORGANIZAR_ESCALAS"] as Cenario[]).map((c) => {
          const r = cen(c);
          const pend = c === "REORGANIZAR_ESCALAS" && pendReorganizar.length > 0;
          return (
            <label key={c} className="cartao radio-cartao" style={{ display: "block" }}>
              <span className="entre">
                <strong>{NOME_CENARIO[c]}</strong>
                <input type="radio" name="cenarioJornada" value={c} form="form-passo3" defaultChecked={p.cenarioJornada === c} required />
              </span>
              <span className="ajuda-texto" style={{ display: "block" }}>
                {textos[c]}
              </span>
              {pend ? (
                <p className="legenda mt-8 mb-0">Informe os empregados por posto, hoje e depois, em cada posto acima.</p>
              ) : (
                <div className="pilha mt-8" style={{ gap: 4 }}>
                  {linha("Valor mensal hoje", brl(r.comparacao?.mensalAntes ?? "0"))}
                  {linha("Valor mensal novo", brl(r.comparacao?.mensalAgora ?? "0"))}
                  {linha("Diferença por mês", brl(r.comparacao?.diferencaMensal ?? "0"))}
                  {c !== "REDUZIR_HORAS" && r.retroativo && linha("Diferença acumulada", brl(r.retroativo.total))}
                </div>
              )}
            </label>
          );
        })}
      </div>
      <p className="legenda mt-8">
        Diferença = novo custo − custo vigente: pode ser positiva, negativa ou zero, e não presume crédito contra o órgão. Variação teórica do valor da hora: {variacaoHoraPct(antes, depois).toFixed(2).replace(".", ",")}%
        (salário-hora com divisor {divisorMensal(antes)} → {divisorMensal(depois)}); o salário mensal é preservado.{" "}
        <a href={JORNADA.fonte.url} target="_blank" rel="noreferrer">
          Fonte
        </a>
      </p>
      {/* D2: linhas do módulo 5 (materiais, equipamentos, uniformes): a pessoa decide quais acompanham o número de empregados */}
      {linhasM5.length > 0 && (
        <details className="cartao" open>
          <summary style={{ cursor: "pointer" }}>Insumos do módulo 5: quais acompanham o número de empregados?</summary>
          <p className="ajuda-texto mt-8">Materiais e equipamentos não mudam com a jornada; uniformes e EPIs seguem o dimensionamento real de pessoal. Ajuste se o seu caso for diferente.</p>
          <ul className="lista-limpa pilha-8">
            {linhasM5.map(({ posto, l }) => (
              <li key={`${posto.id}:${l.id}`}>
                <label className="check">
                  <input type="checkbox" name={`acompanha:${posto.id}:${l.id}`} defaultChecked={acompanha(l)} form="form-passo3" />
                  <span>
                    {l.descricao} · {posto.nome}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <input type="hidden" name="acompanhaEditado" value="1" form="form-passo3" />
        </details>
      )}
    </fieldset>
  );
}

function Passo3({ p, leitura, iaConvencao }: { p: P; leitura: boolean; iaConvencao: boolean }) {
  if (!p.planilhaAntes || !p.planilhaAgora) redirect(`/app/pedidos/${p.id}/passo/2`);
  if (p.gatilho === "JORNADA_EC141")
    return (
      <div className="pilha" style={{ gap: 16 }}>
        <p className="secundario mb-0 leitura">
          Jornada de {p.jornadaAntes} para {p.jornadaDepois} horas por semana. Informe os dados de cada posto, compare os três cenários e escolha um. A planilha nova é montada a partir da escolha.
        </p>
        <CenariosJornada p={p} leitura={leitura} />
        <FormAcao action={concluirPasso3} id="form-passo3" semToast>
          <input type="hidden" name="pedidoId" value={p.id} />
          <input type="hidden" name="dataReferencia" value={paraInputData(p.dataReferencia ?? hojeUTC())} />
          <Rodape voltar={`/app/pedidos/${p.id}/passo/2`} leitura={leitura} />
        </FormAcao>
      </div>
    );
  return (
    <div className="pilha" style={{ gap: 16 }}>
      <p className="secundario mb-0 leitura">
        Atualize pisos, benefícios e encargos com os números da convenção nova. Em cada linha alterada, informe a fonte (a cláusula). A memória de cálculo mostra cada conta e atualiza enquanto você digita.
      </p>
      {!leitura && (iaConvencao || p.sugestoesConvencao) && <ConvencaoIa pedidoId={p.id} emTeste={iaEmTeste("CONVENCAO")} sugestoes={(p.sugestoesConvencao as unknown as SugestoesConvencao | null) ?? null} />}
      <EditorPlanilha
        key={p.atualizadoEm.getTime()}
        pedidoId={p.id}
        qual="agora"
        inicial={p.planilhaAgora as unknown as PlanilhaCustos}
        antes={p.planilhaAntes as unknown as PlanilhaCustos}
        dataBase={p.dataBase ? paraInputData(p.dataBase) : null}
        dataReferenciaInicial={paraInputData(p.dataReferencia ?? hojeUTC())}
        somenteLeitura={leitura}
        formReferencia="form-passo3"
        opcoesRetroativo={{
          retroContarAte: p.retroContarAte,
          retroMesIncompleto: p.retroMesIncompleto,
          retroCompararMes: p.retroCompararMes,
          valoresJaPagos: p.valoresJaPagos ? p.valoresJaPagos.toString() : null,
          retroativoCompetencias: Array.isArray(p.retroativoCompetencias) ? (p.retroativoCompetencias as unknown as CompetenciaRetroativo[]) : [],
          protocoloData: p.protocoloData ? paraInputData(p.protocoloData) : null,
          apostiladoEm: p.apostiladoEm ? paraInputData(p.apostiladoEm) : null,
          gatilho: p.gatilho,
          jornadaInicioEfeitos: p.jornadaInicioEfeitos ? paraInputData(p.jornadaInicioEfeitos) : null,
        }}
      />
      <FormAcao action={concluirPasso3} id="form-passo3" semToast esperarSalvamento>
        <input type="hidden" name="pedidoId" value={p.id} />
        <details className="cartao mb-16">
          <summary style={{ cursor: "pointer" }}>
            Regra da diferença retroativa: contada até {NOME_CONTAR_ATE[p.retroContarAte]}, mês incompleto por {NOME_MES_INCOMPLETO[p.retroMesIncompleto]}
          </summary>
          <p className="ajuda-texto mt-8">O padrão é o usado até hoje. Mude só se o seu jurídico orientar; a regra escolhida aparece na memória e no ofício.</p>
          <div className="linha-form">
            <CampoSelect
              nome="retroContarAte"
              rotulo="Data final da contagem"
              valorInicial={p.retroContarAte}
              opcoes={[
                { valor: "DATA_INFORMADA", rotulo: "A data informada acima (padrão)" },
                { valor: "DATA_PROTOCOLO", rotulo: "A data do protocolo" },
                { valor: "DATA_APOSTILAMENTO", rotulo: "A data do apostilamento" },
              ]}
            />
            <CampoSelect
              nome="retroMesIncompleto"
              rotulo="Mês incompleto"
              valorInicial={p.retroMesIncompleto}
              opcoes={[
                { valor: "DIAS_CORRIDOS", rotulo: "Dias corridos do mês (padrão)" },
                { valor: "MES_30_DIAS", rotulo: "Mês de 30 dias" },
              ]}
            />
          </div>
          <p className="legenda">Enquanto o protocolo ou o apostilamento não acontecem, vale a data informada.</p>
          <label className="check mb-16">
            <input type="checkbox" name="retroCompararMes" defaultChecked={p.retroCompararMes} disabled={leitura} />
            <span>
              Regra do caso em análise
              <span className="ajuda-texto" style={{ display: "block" }}>
                A memória mostra o resultado com dias corridos e com mês de 30 dias, lado a lado. O pedido usa a opção escolhida acima.
              </span>
            </span>
          </label>
          {/* C6: valores já pagos e a última competência paga */}
          <div className="linha-form">
            <CampoDinheiro
              nome="valoresJaPagos"
              rotulo="Valores já pagos pelo órgão no período"
              opcional
              valorInicial={p.valoresJaPagos && Number(p.valoresJaPagos) > 0 ? p.valoresJaPagos.toString() : null}
              ajuda="Se o órgão já pagou parte da diferença, o valor é descontado do retroativo."
            />
            <CampoTexto
              nome="ultimaCompetenciaPaga"
              rotulo="Última competência paga pelo valor anterior"
              opcional
              placeholder="AAAA-MM"
              valorInicial={p.ultimaCompetenciaPaga}
              ajuda="Informativo: aparece na memória."
            />
          </div>
          <RetroativoCompetenciasEditor
            inicial={Array.isArray(p.retroativoCompetencias) ? (p.retroativoCompetencias as unknown as CompetenciaRetroativo[]) : []}
            somenteLeitura={leitura}
          />
          <label className="check mt-16">
            <input type="checkbox" name="calculoManual" defaultChecked={p.calculoManual} disabled={leitura} />
            <span>Este caso exige cálculo manual excepcional</span>
          </label>
          <TextoLongo
            nome="calculoManualJustificativa"
            rotulo="Justificativa do cálculo manual"
            opcional={!p.calculoManual}
            valorInicial={p.calculoManualJustificativa}
            ajuda="Obrigatória quando a opção de cálculo manual estiver marcada; fica registrada na memória."
          />
        </details>
        <Rodape voltar={`/app/pedidos/${p.id}/passo/2`} leitura={leitura} salvandoAntes />
      </FormAcao>
    </div>
  );
}

const TIPO_DOC: Record<string, string> = { planilha_atual: "PLANILHA", convencao_nova: "CONVENCAO", convencao_anterior: "CONVENCAO", folha: "OUTRO", contrato: "CONTRATO" };
const MOTIVO_DOC: Record<string, string> = {
  planilha_atual: "Mostra os custos de partida. É a base da comparação.",
  planilha_nova: "Mostra os custos novos, montada pela Equapar no passo 3.",
  memoria: "A demonstração analítica que a lei exige, linha a linha.",
  convencao_nova: "Prova o novo piso e os benefícios. O órgão confere o registro.",
  convencao_anterior: "Ajuda o órgão a comparar com a convenção da proposta.",
  folha: "Reforça que o novo piso já está sendo pago.",
  contrato: "Facilita a conferência das cláusulas e dos aditivos.",
};

async function Passo4({ p, leitura }: { p: P; leitura: boolean }) {
  const docs = await db.documento.findMany({ where: { pedidoId: p.id }, orderBy: { criadoEm: "desc" } });
  const itens = situacaoChecklist(p, docs);
  const faltam = itens.filter((i) => i.situacao === "FALTA").length;
  const podeEnviar = !leitura && itens.some((i) => !("automatico" in i && i.automatico) && i.situacao !== "ANEXADO");
  // o arquivo que comprova cada item anexado (só quando o tipo identifica o item sem ambiguidade)
  const docDoItem = (id: string) => {
    const tipo = id === "planilha_atual" ? "PLANILHA" : id === "convencao_nova" ? "CONVENCAO" : id === "contrato" ? "CONTRATO" : null;
    return tipo ? docs.find((d) => d.tipo === tipo) : undefined;
  };
  const comprovante = (id: string) => {
    if (id === "planilha_nova") return <a href={`/api/pedidos/${p.id}/arquivos/planilha.xlsx`}>Ver a planilha nova (Excel)</a>;
    if (id === "memoria") return <Link href={`/app/pedidos/${p.id}/memoria`}>Ver a memória de cálculo</Link>;
    const d = docDoItem(id);
    if (d)
      return (
        <>
          <span className="doc-nome">{d.nome}</span> · <a href={`/api/documentos/${d.id}`}>Ver arquivo</a>
        </>
      );
    return <span>{docs.length ? "Você marcou que já tem este documento. Se ele estiver nos anexos abaixo, vai junto no ZIP." : "Você marcou que já tem este documento fora do sistema."}</span>;
  };
  // anexado por marcação ("Já tenho fora do sistema"), sem arquivo que o identifique: selo neutro, não o verde de "Anexado"
  const foraDoSistema = (i: (typeof itens)[number]) => i.situacao === "ANEXADO" && !("automatico" in i && i.automatico) && !docDoItem(i.id);
  return (
    <div className="pilha passo4" style={{ maxWidth: 900, gap: 16 }}>
      <div className="cartao">
        <div className="cartao-cab">
          <h2>Documentos que o órgão vai pedir</h2>
          {faltam ? <SeloSimples texto={`Faltam ${faltam}`} tom="carimbo" icone="alerta" /> : <SeloSimples texto="Tudo pronto" tom="verde" icone="check" />}
        </div>
        <FonteRegra regra={FONTES.analitica} />
        {podeEnviar && (
          <Alerta tipo="info" className="mt-16">
            Não envie folha com nomes ou CPFs de empregados. A planilha de custos basta.
          </Alerta>
        )}
        <ul className="lista-limpa mt-16">
          {itens.map((i) => (
            <li key={i.id} className="item-doc">
              <div className="entre" style={{ alignItems: "flex-start" }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <strong style={{ fontWeight: 500 }}>{i.nome}</strong>
                  <span className="ajuda-texto" style={{ display: "block" }}>
                    {MOTIVO_DOC[i.id]}
                  </span>
                  {i.situacao === "ANEXADO" && <span className="doc-comprovante legenda">{comprovante(i.id)}</span>}
                </div>
                {foraDoSistema(i) ? (
                  <SeloSimples texto="Entregue fora do sistema" tom="neutro" icone="check" />
                ) : (
                  <SeloSimples
                    texto={i.situacao === "ANEXADO" ? "Anexado" : i.situacao === "FALTA" ? "Falta" : "Opcional"}
                    tom={i.situacao === "ANEXADO" ? "verde" : i.situacao === "FALTA" ? "carimbo" : "neutro"}
                    icone={i.situacao === "ANEXADO" ? "check" : i.situacao === "FALTA" ? "alerta" : "relogio"}
                  />
                )}
              </div>
              {!leitura && !("automatico" in i && i.automatico) && i.situacao !== "ANEXADO" && (
                <div className="doc-acoes mt-8">
                  <FormAcao action={anexarDocumentoPedido}>
                    <input type="hidden" name="pedidoId" value={p.id} />
                    <input type="hidden" name="item" value={i.id} />
                    <input type="hidden" name="tipo" value={TIPO_DOC[i.id] ?? "OUTRO"} />
                    <AreaArquivo compacta enviarAoEscolher tipos={["pdf", "excel", "word", "imagem"]} />
                  </FormAcao>
                  <FormAcao action={marcarItem} semToast>
                    <input type="hidden" name="pedidoId" value={p.id} />
                    <input type="hidden" name="item" value={i.id} />
                    <input type="hidden" name="valor" value="ANEXADO" />
                    <BotaoEnvio className="btn btn-discreto">Já tenho fora do sistema</BotaoEnvio>
                  </FormAcao>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
      {docs.length > 0 && (
        <div className="cartao">
          <h2>Anexos deste pedido</h2>
          <ul className="lista-limpa pilha-8">
            {docs.map((d) => (
              <li key={d.id} className="entre" style={{ fontSize: 14 }}>
                <a href={`/api/documentos/${d.id}`}>{d.nome}</a>
                <span className="legenda">{dataLocal(d.criadoEm)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <FormAcao action={concluirPasso4} semToast>
        <input type="hidden" name="pedidoId" value={p.id} />
        <Rodape voltar={`/app/pedidos/${p.id}/passo/3`} leitura={leitura} />
      </FormAcao>
    </div>
  );
}

function Passo5({
  p,
  leitura,
  podeAprovar,
  bloqueio,
  pacoteLink,
  dono,
}: {
  p: P;
  leitura: boolean;
  podeAprovar: boolean;
  bloqueio: Bloqueio | null;
  pacoteLink: string | null;
  dono: boolean;
}) {
  const calc = calcularPedido(p);
  const aprovada = aprovacaoValida(p);
  const c = calc.comparacao;
  const ok = c && !c.erros.length;
  return (
    <div className="pilha" style={{ gap: 24 }}>
      {ok ? (
        <div className="cartoes-numero mb-0">
          <div className="cartao cartao-numero">
            <span className="rotulo-n">Diferença por mês</span>
            <span className="valor-n" style={{ display: "block" }}>
              {brl(c.diferencaMensal)}
            </span>
            <span className="det-n">
              {brl(c.mensalAntes)} → {brl(c.mensalAgora)} {c.variacaoPct && `(+${pct(c.variacaoPct)})`}
            </span>
          </div>
          <div className="cartao cartao-numero">
            <span className="rotulo-n">Desde a data-base</span>
            <span className="valor-n" style={{ display: "block" }}>
              {calc.retroativo ? brl(calc.retroativo.total) : "—"}
            </span>
            <span className="det-n">
              de {data(p.dataBase)} até {data(calc.dataReferencia)}
            </span>
          </div>
          <div className="cartao cartao-numero">
            <span className="rotulo-n">Memória de cálculo</span>
            <span className="valor-n" style={{ display: "block", fontSize: 20, lineHeight: "28px" }}>
              {aprovada ? (
                <span className="fileira" style={{ color: "var(--verde)" }}>
                  <CheckCircle2 size={22} strokeWidth={1.5} aria-hidden /> Aprovada
                </span>
              ) : (
                "Aguardando aprovação"
              )}
            </span>
            <span className="det-n">{aprovada ? `por ${p.memoriaAprovadaPor}` : "Contador ou Dono aprova"}</span>
          </div>
        </div>
      ) : (
        <Alerta tipo="erro" titulo="O cálculo tem pendências">
          Volte ao <Link href={`/app/pedidos/${p.id}/passo/3`}>passo 3</Link> para corrigir.
        </Alerta>
      )}

      <div className="grade-2">
        <div className="cartao">
          <h2>Resumo</h2>
          <dl className="dl-resumo">
            <dt>Motivo</dt>
            <dd>
              {NOME_GATILHO[p.gatilho]}
              {p.convencao ? ` · ${p.convencao.nome}` : ""}
            </dd>
            <dt>
              <Termo>Data-base</Termo>
            </dt>
            <dd>{data(p.dataBase)}</dd>
            <dt>Depósito da convenção</dt>
            <dd>{data(p.dataDeposito)}</dd>
          </dl>
          {/* sem aprovação, revisar a memória é o próximo passo: ele é a ação principal */}
          <Link href={`/app/pedidos/${p.id}/memoria`} className={podeAprovar && !aprovada ? "btn btn-primario mt-16" : "btn mt-16"}>
            <FileSpreadsheet size={16} strokeWidth={1.5} aria-hidden />
            {podeAprovar && !aprovada ? "Revisar e aprovar a memória" : "Ver a memória de cálculo"}
          </Link>
        </div>
        <div className="cartao">
          <h2>Gerar o pedido</h2>
          <p className="secundario">A Equapar monta o ofício (Word e PDF), a planilha (Excel), a memória de cálculo (PDF) e um ZIP com os anexos, prontos para protocolar.</p>
          {!aprovada && <Alerta tipo="atencao">A memória precisa ser aprovada por Contador ou Dono antes de gerar.</Alerta>}
          {bloqueio && <BloqueioPlano bloqueio={bloqueio} pedidoId={p.id} pacoteLink={pacoteLink} dono={dono} />}
          <FormAcao action={gerarPedido} semToast>
            <input type="hidden" name="pedidoId" value={p.id} />
            {revisaoEspecialistaAtiva() && (
              <label className="check mt-16" style={{ marginBottom: 8 }}>
                <input type="checkbox" name="revisao" defaultChecked={p.revisaoEspecialista} disabled={leitura} />
                <span>
                  Pedir revisão de especialista
                  <span className="ajuda-texto" style={{ display: "block" }}>
                    Cobrada à parte. Um profissional confere a memória antes do protocolo.
                  </span>
                </span>
              </label>
            )}
            <div className="rodape-assistente">
              <Link href={`/app/pedidos/${p.id}/passo/4`} className="btn">
                Voltar
              </Link>
              {!leitura && (
                <div className="gerar-acao">
                  {!aprovada && <span className="legenda gerar-motivo">Bloqueado: falta aprovar a memória.</span>}
                  {aprovada && bloqueio && <span className="legenda gerar-motivo">Bloqueado: veja acima o que falta.</span>}
                  <BotaoEnvio className={aprovada && !bloqueio ? undefined : "btn btn-bloqueado"} pendente="Gerando o ofício, a planilha e a memória…">
                    <FileText size={16} strokeWidth={1.5} aria-hidden /> Gerar pedido
                  </BotaoEnvio>
                </div>
              )}
            </div>
          </FormAcao>
        </div>
      </div>
    </div>
  );
}

/** O que falta, no plano, para gerar este pedido (com o caminho para resolver). */
function BloqueioPlano({ bloqueio, pedidoId, pacoteLink, dono }: { bloqueio: Bloqueio; pedidoId: string; pacoteLink: string | null; dono: boolean }) {
  if (bloqueio.motivo === "PACOTE_JORNADA")
    return (
      <Alerta tipo="info" titulo="Pacote Jornada 40 horas" className="mt-16">
        <p className="mb-8">{bloqueio.mensagem}</p>
        {pacoteLink && !pacoteLink.startsWith("/") ? (
          <p className="mb-0">
            <a href={pacoteLink} target="_blank" rel="noopener noreferrer">
              Pagar o pacote
            </a>
            . Assim que o pagamento for confirmado, o botão Gerar libera.
          </p>
        ) : pacoteLink ? (
          <p className="mb-0">
            Cobrança aberta. <Link href="/app/configuracoes?aba=cobranca#faturas">Ver a fatura</Link>.
          </p>
        ) : dono ? (
          <FormAcao action={comprarPacoteJornada}>
            <input type="hidden" name="pedidoId" value={pedidoId} />
            <BotaoEnvio className="btn btn-primario" pendente="Abrindo a cobrança…">
              Comprar o pacote (R$ {bloqueio.valor?.toLocaleString("pt-BR")})
            </BotaoEnvio>
            <p className="legenda mt-8 mb-0">Ou assine a Carteira anual, que já inclui a jornada, em Configurações › Cobrança.</p>
          </FormAcao>
        ) : (
          <p className="mb-0">Peça ao Dono da conta para comprar o pacote (Configurações › Cobrança ou este passo).</p>
        )}
      </Alerta>
    );
  if (bloqueio.motivo === "JORNADA_CONSULTA" || bloqueio.motivo === "PILOTO_POSTOS")
    return (
      <Alerta tipo="atencao" className="mt-16">
        <p>{bloqueio.mensagem}</p>
        <Contato agenda={false} />
      </Alerta>
    );
  return (
    <Alerta tipo="atencao" className="mt-16">
      <p className="mb-8">{bloqueio.mensagem}</p>
      <Link href="/app/configuracoes?aba=cobranca" className="btn btn-primario">
        Ver os planos
      </Link>
    </Alerta>
  );
}

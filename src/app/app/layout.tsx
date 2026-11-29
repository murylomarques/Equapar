import { Bell, CalendarClock, DollarSign, FileText, LayoutList, Menu, Scale, Search, Settings, Users, LogOut } from "lucide-react";
import { Suspense } from "react";
import { RolarAbaAtiva } from "@/components/rolar-aba-ativa";
import Link from "next/link";
import { contaSoConsulta, contexto, ehDemo, escopoContratos, pode } from "@/lib/auth";
import { db } from "@/lib/db";
import { Logo } from "@/components/logo";
import { MenuSuspenso } from "@/components/ui/estrutura";
import { LinkNav } from "./link-nav";
import { SeletorEmpresa } from "./seletor-empresa";
import { AtalhoBusca } from "./atalho-busca";
import { sair } from "../(auth)/acoes";
import { contarAvisosPendentes } from "./avisos/eventos";
import { FormAcao } from "@/components/form-acao";
import { BotaoEnvio } from "@/components/botao-envio";
import { reenviarConfirmacao } from "./acoes";
import "./app.css";
import "./pedidos/pedidos.css";
import { Provedores } from "@/components/ui/provedores";
import { modoPiloto } from "@/lib/chaves";
import { exigirPlanoLigado, PRECOS } from "@/lib/planos";
import { podeVerPainel } from "@/lib/metricas";

export const dynamic = "force-dynamic";

const NOME_PLANO = { GRATIS: "nenhum (só consulta)", PILOTO: "piloto", CARTEIRA: "carteira", ASSESSORIA: "assessoria" } as const;

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await contexto();
  const assessoria = ctx.conta.tipo === "ASSESSORIA";
  const [avisosPendentes, trabalhosProntos, pedidosAbertos, aReceber] = await Promise.all([
    // o mesmo número da aba "Precisa de você" (eventos pendentes que pedem ação), nunca outra contagem
    contarAvisosPendentes(ctx),
    db.trabalhoFundo.count({ where: { usuarioId: ctx.usuario.id, status: { in: ["PRONTO", "ERRO"] }, vistoEm: null } }),
    db.pedido.count({ where: { contrato: escopoContratos(ctx), estado: { in: ["EM_ANALISE", "CALCULO_VALIDADO"] } } }),
    db.pedido.count({ where: { contrato: escopoContratos(ctx), estado: { in: ["DEFERIDO", "FATURADO"] } } }),
  ]);
  const sino = avisosPendentes + trabalhosProntos;
  const rotuloSino = avisosPendentes
    ? `Avisos: ${avisosPendentes} ${avisosPendentes === 1 ? "precisa" : "precisam"} de você`
    : trabalhosProntos
      ? "Avisos: tarefa em segundo plano concluída"
      : "Avisos";
  const demo = ehDemo(ctx);
  const totalContas = demo ? 1 : await db.membro.count({ where: { usuarioId: ctx.usuario.id } }); // L14
  return (
    <Provedores>
    <div className="app">
      <aside className="app-lateral" aria-label="Navegação do produto">
        <div style={{ padding: "0 12px" }}>
          <Logo href="/app/hoje" largura={112} />
        </div>
        <nav>
          <LinkNav href="/app/hoje" icone={<CalendarClock size={20} strokeWidth={1.5} />}>
            Hoje
          </LinkNav>
          <LinkNav href="/app/carteira" icone={<LayoutList size={20} strokeWidth={1.5} />}>
            Carteira
          </LinkNav>
          <LinkNav href="/app/pedidos" icone={<FileText size={20} strokeWidth={1.5} />} contador={pedidosAbertos} rotuloContador="pedidos em andamento">
            Pedidos
          </LinkNav>
          <LinkNav href="/app/a-receber" icone={<DollarSign size={20} strokeWidth={1.5} />} contador={aReceber} rotuloContador="valores a receber">
            A receber
          </LinkNav>
          <LinkNav href="/app/convencoes" icone={<Scale size={20} strokeWidth={1.5} />}>
            Convenções
          </LinkNav>
          {assessoria && (
            <LinkNav href="/app/clientes" icone={<Users size={20} strokeWidth={1.5} />}>
              Clientes
            </LinkNav>
          )}
        </nav>
        <nav className="nav-conta" aria-label="Avisos e configurações">
          <LinkNav href="/app/avisos" icone={<Bell size={20} strokeWidth={1.5} />} contador={avisosPendentes} rotuloContador="avisos que precisam de você">
            Avisos
          </LinkNav>
          <LinkNav href="/app/configuracoes" icone={<Settings size={20} strokeWidth={1.5} />}>
            Configurações
          </LinkNav>
        </nav>
        <div className="rodape-lateral">
          {ctx.conta.nome}
          <br />
          Plano {NOME_PLANO[ctx.conta.plano]}
        </div>
      </aside>

      <div className="app-principal">
        {demo && (
          <div className="faixa-demo">
            {ctx.conta.demo
              ? "Demonstração com dados fictícios: experimente à vontade. Nada é enviado por e-mail ou WhatsApp, e esta cópia some em 4 horas. "
              : "Demonstração com dados fictícios, só para leitura. Nada aqui é de uma empresa real. "}
            <Link href="/criar-conta">Crie sua conta para usar</Link>.
          </div>
        )}
        <header className="app-topo">
          <span className="so-celular">
            <Logo href="/app/hoje" largura={96} />
          </span>
          <form action="/app/busca" className="app-busca so-desktop" role="search">
            <Search size={16} strokeWidth={1.5} aria-hidden />
            <label htmlFor="busca" className="sr-only">
              Buscar contrato
            </label>
            <input id="busca" name="q" type="search" placeholder="Buscar contrato, órgão ou objeto" aria-keyshortcuts="/" />
            <kbd className="atalho-tecla" aria-hidden>
              /
            </kbd>
          </form>
          <AtalhoBusca />
          <div className="fileira" style={{ marginLeft: "auto" }}>
            {assessoria && <SeletorEmpresa empresas={ctx.empresas.map((e) => ({ id: e.id, nome: e.razaoSocial }))} atual={ctx.empresaId} />}
            <Link href="/app/busca" className="icone-botao so-celular" aria-label="Buscar">
              <Search size={20} strokeWidth={1.5} />
            </Link>
            <Link href="/app/avisos" className="icone-botao" aria-label={rotuloSino}>
              <Bell size={20} strokeWidth={1.5} />
              {sino > 0 && <span className="ponto" aria-hidden />}
            </Link>
            <MenuSuspenso rotulo={`Conta de ${ctx.usuario.nome.split(" ")[0]}`} className="btn btn-pequeno" conteudoBotao={ctx.usuario.nome.split(" ")[0]}>
              <div className="cab-menu">
                <strong style={{ display: "block", color: "var(--tinta)", fontSize: 14 }}>{ctx.usuario.nome}</strong>
                {ctx.usuario.email}
              </div>
              <hr />
              <Link href="/app/configuracoes" role="menuitem">
                <Settings size={16} strokeWidth={1.5} aria-hidden /> Configurações
              </Link>
              <Link href="/app/avisos" role="menuitem">
                <Bell size={16} strokeWidth={1.5} aria-hidden /> Avisos
              </Link>
              {!demo && !modoPiloto() && (
                <Link href="/app/trocar-conta" role="menuitem">
                  <Users size={16} strokeWidth={1.5} aria-hidden /> {totalContas > 1 ? "Trocar de conta" : "Contas"}
                </Link>
              )}
              <hr />
              <form action={sair}>
                <button type="submit" role="menuitem">
                  <LogOut size={16} strokeWidth={1.5} aria-hidden /> Sair
                </button>
              </form>
            </MenuSuspenso>
          </div>
        </header>
        <Suspense fallback={null}>
          <RolarAbaAtiva />
        </Suspense>
        <main id="conteudo" className="app-conteudo">
          {/* 4.2: passada a carência sem pagamento, a conta fica só para consulta; os botões de edição somem (podeNaConta) */}
          {!demo && contaSoConsulta(ctx.conta) && (
            <div className="faixa-confirmar" role="status">
              <span>
                <strong>Conta só para consulta.</strong> O pagamento da assinatura não foi identificado: dá para ver tudo e exportar os dados, mas não para editar. Nenhum dado foi
                apagado. {pode(ctx.papel, "gerenciar_conta") ? "Regularize em Configurações › Cobrança." : "Peça a um Dono da conta para regularizar em Configurações › Cobrança."}
              </span>
              <Link href="/app/configuracoes?aba=cobranca" className="btn btn-pequeno">
                Ver a cobrança
              </Link>
            </div>
          )}
          {/* plano obrigatório (29/11/2026): sem plano, a conta só consulta; a faixa mostra o caminho para contratar */}
          {!demo && !contaSoConsulta(ctx.conta) && ctx.conta.plano === "GRATIS" && exigirPlanoLigado() && !podeVerPainel(ctx.usuario.email) && (
            <div className="faixa-confirmar" role="status">
              <span>
                <strong>Sua conta está sem plano.</strong> Você vê a carteira e os prazos. Para montar pedidos e receber os avisos, escolha o Piloto (
                {`R$ ${PRECOS.pilotoPorPedido.toLocaleString("pt-BR")}`} pelo primeiro pedido) ou a Carteira.
                {pode(ctx.papel, "gerenciar_conta") ? "" : " Peça a um Dono da conta para contratar."}
              </span>
              <Link href="/app/configuracoes?aba=cobranca" className="btn btn-pequeno">
                Ver os planos
              </Link>
            </div>
          )}
          {!demo && !ctx.usuario.emailVerificadoEm && (
            <div className="faixa-confirmar" role="status">
              <span>
                Confirme seu e-mail (<strong>{ctx.usuario.email}</strong>) para receber os avisos de prazo. O link está na sua caixa de entrada.
              </span>
              <FormAcao action={reenviarConfirmacao} className="fileira" semToast={false}>
                <BotaoEnvio className="btn btn-pequeno">Reenviar o link</BotaoEnvio>
              </FormAcao>
            </div>
          )}
          {children}
        </main>
      </div>

      <nav className="app-inferior" aria-label="Navegação no celular">
        <LinkNav href="/app/hoje" icone={<CalendarClock size={22} strokeWidth={1.5} />}>
          Hoje
        </LinkNav>
        <LinkNav href="/app/carteira" icone={<LayoutList size={22} strokeWidth={1.5} />}>
          Carteira
        </LinkNav>
        <LinkNav href="/app/pedidos" icone={<FileText size={22} strokeWidth={1.5} />} contador={pedidosAbertos} rotuloContador="pedidos em andamento">
          Pedidos
        </LinkNav>
        <LinkNav href="/app/a-receber" icone={<DollarSign size={22} strokeWidth={1.5} />}>
          A receber
        </LinkNav>
        {/* 5.2: Convenções, Avisos, Configurações e Clientes ficam em "Mais" */}
        <LinkNav href="/app/mais" icone={<Menu size={22} strokeWidth={1.5} />} tambemEm={["/app/convencoes", "/app/avisos", "/app/configuracoes", "/app/clientes", "/app/trocar-conta"]}>
          Mais
        </LinkNav>
      </nav>
    </div>
    </Provedores>
  );
}

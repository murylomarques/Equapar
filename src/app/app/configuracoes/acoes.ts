"use server";
import { revalidatePath } from "next/cache";
import { registrarEvento } from "@/lib/eventos";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { Papel, Plano } from "@prisma/client";
import { conferirSenha, conferirTotp, exigirUsuario, encerrarSessao, exigir, hashSenha, novoTotp, registrarHistorico, senhaFraca } from "@/lib/auth";
import { db } from "@/lib/db";
import { modoPiloto } from "@/lib/chaves";
import { tentar, texto, type Resultado } from "@/lib/acao";
import { appUrl, enviar } from "@/lib/mensagens";
import { rodarAvisos } from "@/lib/avisos";
import { apagarPastaConta } from "@/lib/storage";
import { EMAIL_DEMO } from "@/lib/site";
import { normalizarTelefoneBR } from "@/lib/telefone";
import { gerarCodigosRecuperacao } from "@/lib/recuperacao";
import { tokenConvite } from "@/lib/convite";
import { enfileirar } from "@/lib/fila";
import { abrirCobrancaDoPlano, agendarMudanca, cancelarRenovacao, processarEventoPagamento, reativarRenovacao } from "@/lib/cobranca-servidor";
import { simulacaoPermitida } from "@/lib/cobranca";
import { preverMudanca } from "@/lib/assinatura";
import { data } from "@/lib/format";

export async function salvarConta(_: Resultado, fd: FormData): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigir("gerenciar_conta");
    const nome = texto(fd, "nome");
    if (!nome) return { erro: "Informe o nome da conta." };
    const cor = texto(fd, "marcaCor");
    if (cor && !/^#[0-9a-f]{6}$/i.test(cor)) return { erro: "Cor inválida. Use o formato #1E7A55." };
    await db.conta.update({
      where: { id: ctx.conta.id },
      data: { nome, marcaNome: texto(fd, "marcaNome") || null, marcaCor: cor || null, mostrarValoresWhatsapp: fd.get("mostrarValoresWhatsapp") === "on" },
    });
    await registrarHistorico(ctx, "Alterou os dados da conta");
    revalidatePath("/app", "layout");
    return { ok: "Salvo." };
  });
}

export async function salvarAvisos(_: Resultado, fd: FormData): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigirUsuario();
    if (ctx.usuario.email === EMAIL_DEMO) return { erro: "A demonstração é só para leitura." };
    const canal = z.enum(["EMAIL", "WHATSAPP", "AMBOS"]);
    const prefs = {
      prazo: canal.parse(texto(fd, "prazo") || "AMBOS"),
      resposta: canal.parse(texto(fd, "resposta") || "EMAIL"),
      deferido: canal.parse(texto(fd, "deferido") || "AMBOS"),
      semanal: fd.get("semanal") === "on",
      hora: Math.min(23, Math.max(0, Number(texto(fd, "hora")) || 7)),
    };
    // C5: grava no formato internacional (+55 DDD número), o que a Meta exige
    const bruto = texto(fd, "whatsapp");
    const whats = bruto ? normalizarTelefoneBR(bruto) : null;
    if (bruto && !whats) return { campos: { whatsapp: "Digite o WhatsApp com DDD, por exemplo (27) 99999-0000." } };
    const consent = fd.get("consentimento") === "on";
    if (whats && !consent) return { campos: { consentimento: "Para receber avisos no WhatsApp, marque a autorização." } };
    await db.usuario.update({
      where: { id: ctx.usuario.id },
      data: {
        prefsAvisos: prefs,
        whatsapp: whats || null,
        whatsappConsentEm: whats && consent ? ctx.usuario.whatsappConsentEm ?? new Date() : null,
      },
    });
    revalidatePath("/app/configuracoes");
    return { ok: "Preferências de aviso salvas." };
  });
}

export async function convidarPessoa(_: Resultado, fd: FormData): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigir("gerenciar_conta");
    const email = texto(fd, "email").toLowerCase();
    const nome = texto(fd, "nome");
    const papel = z.enum(["DONO", "GERENTE", "CONTADOR", "LEITURA"]).parse(texto(fd, "papel")) as Papel;
    const campos: Record<string, string> = {};
    if (!nome) campos.nome = "Digite o nome da pessoa.";
    if (!z.string().email().safeParse(email).success) campos.email = "Digite um e-mail válido, como nome@empresa.com.br.";
    if (Object.keys(campos).length) return { campos };
    // S12: quem não tem conta é criado SEM senha e recebe um link (7 dias) para definir a própria
    let u = await db.usuario.findUnique({ where: { email } });
    const nova = !u;
    if (!u) u = await db.usuario.create({ data: { nome, email } });
    const ja = await db.membro.findUnique({ where: { usuarioId_contaId: { usuarioId: u.id, contaId: ctx.conta.id } } });
    if (ja) return { erro: "Esta pessoa já está na conta." };
    await db.membro.create({ data: { usuarioId: u.id, contaId: ctx.conta.id, papel } });
    const precisaSenha = nova || !u.senhaHash;
    const link = precisaSenha ? appUrl(`/convite?t=${encodeURIComponent(tokenConvite(u, ctx.conta.id))}`) : appUrl("/entrar");
    await enviar({
      contaId: ctx.conta.id,
      chave: `CONVITE:${ctx.conta.id}:${u.id}:${Date.now()}`,
      tipo: "CONVITE",
      canal: "EMAIL",
      destino: email,
      assunto: `${ctx.usuario.nome} convidou você para a Equapar`,
      corpo: precisaSenha
        ? `${ctx.usuario.nome} convidou você para a conta ${ctx.conta.nome} na Equapar. Para entrar, crie a sua senha neste link, que vale por 7 dias: ${link}`
        : `${ctx.usuario.nome} adicionou você à conta ${ctx.conta.nome} na Equapar. Entre com o seu e-mail e a sua senha de sempre: ${link}`,
    });
    await registrarHistorico(ctx, `Convidou ${nome} (${papel.toLowerCase()})`);
    revalidatePath("/app/configuracoes");
    return { ok: precisaSenha ? `Convite enviado para ${email}. O link vale por 7 dias.` : `${nome} foi adicionada à conta e recebeu um aviso por e-mail.` };
  });
}

export async function mudarPapel(_: Resultado, fd: FormData): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigir("gerenciar_conta");
    const membroId = texto(fd, "membroId");
    const papel = z.enum(["DONO", "GERENTE", "CONTADOR", "LEITURA"]).parse(texto(fd, "papel")) as Papel;
    const m = await db.membro.findFirst({ where: { id: membroId, contaId: ctx.conta.id } });
    if (!m) return { erro: "Pessoa não encontrada." };
    if (m.papel === "DONO" && papel !== "DONO" && (await db.membro.count({ where: { contaId: ctx.conta.id, papel: "DONO" } })) === 1)
      return { erro: "A conta precisa de pelo menos um Dono." };
    await db.membro.update({ where: { id: m.id }, data: { papel } });
    revalidatePath("/app/configuracoes");
    return { ok: "Papel alterado." };
  });
}

export async function removerPessoa(_: Resultado, fd: FormData): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigir("gerenciar_conta");
    const m = await db.membro.findFirst({ where: { id: texto(fd, "membroId"), contaId: ctx.conta.id } });
    if (!m) return { erro: "Pessoa não encontrada." };
    if (m.usuarioId === ctx.usuario.id) return { erro: "Você não pode remover a si mesmo." };
    if (m.papel === "DONO" && (await db.membro.count({ where: { contaId: ctx.conta.id, papel: "DONO" } })) === 1) return { erro: "A conta precisa de pelo menos um Dono." };
    await db.membro.delete({ where: { id: m.id } });
    await db.sessao.updateMany({ where: { usuarioId: m.usuarioId, contaId: ctx.conta.id }, data: { contaId: null } });
    revalidatePath("/app/configuracoes");
    return { ok: "Pessoa removida." };
  });
}

/**
 * P0: mudança de plano com regra única (lib/assinatura.ts, preverMudanca), a mesma que a tela mostra antes de confirmar:
 *  - compra ou upgrade: abre a cobrança; o plano vale quando o pagamento for confirmado;
 *  - "sem plano" (GRATIS) com período pago: cancela a renovação; o acesso pago segue até o fim do período;
 *  - downgrade entre planos pagos ou troca de ciclo: vale na renovação;
 *  - nada é cobrado proporcionalmente nem vira crédito sem regra comercial explícita.
 */
export async function mudarPlano(_: Resultado, fd: FormData): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigir("gerenciar_conta");
    const plano = z.enum(["GRATIS", "PILOTO", "CARTEIRA", "ASSESSORIA"]).parse(texto(fd, "plano")) as Plano;
    const ciclo = texto(fd, "ciclo") === "ANUAL" ? "ANUAL" : "MENSAL";
    const metodo = z.enum(["PIX", "BOLETO", "CARTAO", "ESCOLHER"]).catch("ESCOLHER").parse(texto(fd, "metodo") || "ESCOLHER");
    const agora = new Date();
    const conta = await db.conta.findUniqueOrThrow({ where: { id: ctx.conta.id } });
    // no modo piloto o plano Assessoria não está à venda (a tela já o esconde; aqui fecha o acesso direto pelo formulário)
    if (plano === "ASSESSORIA" && modoPiloto() && conta.plano !== "ASSESSORIA") return { erro: "O plano Assessoria ainda não está aberto. Fale com a gente." };
    const prev = preverMudanca(conta, plano, agora, ciclo);
    if (!prev.possivel) return { erro: [prev.titulo, ...prev.linhas].join(" ") };
    if (prev.efeito === "REATIVAR") {
      await reativarRenovacao(conta.id);
      await registrarHistorico(ctx, "Manteve a assinatura (desfez o cancelamento da renovação)");
      revalidatePath("/app", "layout");
      return { ok: "Assinatura mantida. A renovação volta a valer." };
    }
    if (plano === "GRATIS") {
      const r = await cancelarRenovacao(conta.id, agora);
      const informado = texto(fd, "motivo");
      const motivo = ["PRECO", "POUCO_USO", "FALTOU_FUNCAO", "TEMPORARIO", "OUTRO"].includes(informado) ? informado : "NAO_INFORMADO";
      await registrarEvento("renovacao_cancelada", { motivo, agendado: r.agendado });
      await registrarHistorico(
        ctx,
        r.devolucao ? `Cancelou a assinatura com devolução de R$ ${r.devolucao.valor}` : r.agendado ? `Cancelou a renovação; o plano pago segue até ${data(r.ate)}` : "Ficou sem plano (só consulta)",
      );
      revalidatePath("/app", "layout");
      return {
        ok: r.devolucao
          ? `Assinatura cancelada. ${r.devolucao.explicacao} A devolução é feita pelo mesmo meio de pagamento, em até 10 dias úteis; a confirmação foi enviada por e-mail.`
          : r.agendado
          ? `Renovação cancelada. Você continua com o plano atual até ${data(r.ate)}; depois, a conta fica sem plano, só para consulta e exportação.`
          : "A conta ficou sem plano. Seus dados continuam disponíveis para consulta e exportação, nos prazos dos termos de uso.",
      };
    }
    if (prev.efeito === "AGENDADO") {
      // downgrade ou troca de ciclo: a renovação ainda não iniciada é refeita no plano e no ciclo novos
      await db.conta.update({ where: { id: conta.id }, data: { ciclo } });
      await agendarMudanca(conta.id, plano, agora);
      await registrarHistorico(ctx, `Agendou a mudança para o plano ${plano.toLowerCase()} (${ciclo.toLowerCase()}) na renovação`);
      revalidatePath("/app", "layout");
      return { ok: `Mudança agendada para ${data(prev.quando)}. Nada foi cobrado agora.` };
    }
    const r = await abrirCobrancaDoPlano(conta.id, plano, ciclo, metodo, ctx.usuario.email, agora);
    await registrarEvento("cobranca_aberta", { plano, ciclo });
    await registrarHistorico(ctx, `Escolheu o plano ${plano.toLowerCase()} (${ciclo.toLowerCase()}); cobrança aberta`);
    revalidatePath("/app/configuracoes");
    return { ok: r.modo === "simulacao" ? "Cobrança aberta (simulação). Use Simular pagamento na fatura para testar." : "Cobrança aberta. Pague pelo link da fatura; o plano muda quando o pagamento for confirmado.", dados: { link: r.link } };
  });
}

/** 4.2, só em simulação (sem ASAAS_API_KEY): simula o pagamento ou o vencimento de uma fatura da própria conta. */
export async function simularEventoFatura(_: Resultado, fd: FormData): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigir("gerenciar_conta");
    if (!simulacaoPermitida()) return { erro: "A simulação de pagamento não está disponível neste ambiente." };
    const f = await db.fatura.findFirst({ where: { id: texto(fd, "faturaId"), contaId: ctx.conta.id } });
    if (!f) return { erro: "Fatura não encontrada nesta conta." };
    const evento = texto(fd, "evento") === "VENCIDO" ? "VENCIDO" : "PAGO";
    await processarEventoPagamento({ faturaId: f.id, evento });
    revalidatePath("/app", "layout");
    return { ok: evento === "PAGO" ? "Pagamento simulado." : "Vencimento simulado." };
  });
}

export async function trocarSenha(_: Resultado, fd: FormData): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigirUsuario();
    if (ctx.usuario.email === EMAIL_DEMO) return { erro: "A demonstração é só para leitura." };
    const atual = String(fd.get("atual") ?? "");
    const nova = String(fd.get("nova") ?? "");
    if (ctx.usuario.senhaHash && !(await conferirSenha(atual, ctx.usuario.senhaHash))) return { erro: "A senha atual não confere." };
    const fraca = senhaFraca(nova, { duasEtapas: ctx.usuario.totpAtivo, email: ctx.usuario.email });
    if (fraca) return { erro: fraca };
    await db.usuario.update({ where: { id: ctx.usuario.id }, data: { senhaHash: await hashSenha(nova) } });
    await db.sessao.deleteMany({ where: { usuarioId: ctx.usuario.id, id: { not: ctx.sessaoId } } });
    return { ok: "Senha trocada. As outras sessões foram encerradas." };
  });
}

/**
 * C8. Começa a configurar (ou trocar) o aplicativo autenticador. Com as duas etapas ativas, exige o
 * código atual ou a senha. O segredo novo fica pendente: o atual continua valendo até a confirmação.
 */
export async function iniciar2fa(_?: Resultado, fd?: FormData): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigirUsuario();
    if (ctx.usuario.email === EMAIL_DEMO) return { erro: "A demonstração é só para leitura." };
    if (ctx.usuario.totpAtivo) {
      const codigo = fd ? texto(fd, "codigo") : "";
      const senha = fd ? String(fd.get("senha") ?? "") : "";
      const okCodigo = !!codigo && !!ctx.usuario.totpSegredoCifrado && conferirTotp(ctx.usuario.totpSegredoCifrado, codigo);
      const okSenha = !okCodigo && !!senha && (await conferirSenha(senha, ctx.usuario.senhaHash));
      if (!okCodigo && !okSenha) return { erro: "Para trocar o aplicativo, digite o código atual do aplicativo ou a sua senha." };
    }
    const { segredoCifrado, uri } = novoTotp(ctx.usuario.email);
    await db.usuario.update({ where: { id: ctx.usuario.id }, data: { totpSegredoPendente: segredoCifrado } });
    const QR = await import("qrcode");
    const svg = await QR.toString(uri, { type: "svg", margin: 1, width: 200 });
    return { ok: "Leia o código no aplicativo autenticador e confirme abaixo.", dados: { svg, uri } };
  });
}

export async function confirmar2faConfig(_: Resultado, fd: FormData): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigirUsuario();
    const u = await db.usuario.findUnique({ where: { id: ctx.usuario.id } });
    if (!u?.totpSegredoPendente) return { erro: "Comece a configuração de novo." };
    if (!conferirTotp(u.totpSegredoPendente, texto(fd, "codigo"))) return { erro: "Código não confere. Confira o relógio do celular e tente o código atual." };
    const { codigos, hashes } = gerarCodigosRecuperacao();
    await db.usuario.update({
      where: { id: u.id },
      data: { totpSegredoCifrado: u.totpSegredoPendente, totpSegredoPendente: null, totpAtivo: true, codigosRecuperacao: hashes },
    });
    revalidatePath("/app/configuracoes");
    return { ok: "Verificação em duas etapas ativada. Guarde os códigos de recuperação.", dados: { codigos } };
  });
}

export async function desativar2fa(_: Resultado, fd: FormData): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigirUsuario();
    const u = await db.usuario.findUnique({ where: { id: ctx.usuario.id } });
    if (!u?.totpSegredoCifrado || !conferirTotp(u.totpSegredoCifrado, texto(fd, "codigo"))) return { erro: "Para desativar, digite o código atual do aplicativo." };
    await db.usuario.update({ where: { id: u.id }, data: { totpAtivo: false, totpSegredoCifrado: null, totpSegredoPendente: null, codigosRecuperacao: [] } });
    revalidatePath("/app/configuracoes");
    return { ok: "Verificação em duas etapas desativada." };
  });
}

export async function encerrarOutraSessao(_: Resultado, fd: FormData): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigirUsuario();
    await db.sessao.deleteMany({ where: { id: texto(fd, "sessaoId"), usuarioId: ctx.usuario.id } });
    revalidatePath("/app/configuracoes");
    return { ok: "Sessão encerrada." };
  });
}

export async function excluirConta(_: Resultado, fd: FormData): Promise<Resultado> {
  const r = await tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigir("gerenciar_conta");
    if (texto(fd, "confirmacao") !== "EXCLUIR") return { campos: { confirmacao: "Digite EXCLUIR, em maiúsculas, para confirmar." } };
    const membros = await db.membro.findMany({ where: { contaId: ctx.conta.id } });
    // L6: banco primeiro; se falhar, os arquivos continuam lá e nada fica órfão no banco
    await db.conta.delete({ where: { id: ctx.conta.id } });
    await apagarPastaConta(ctx.conta.id).catch((e) => console.error("[excluir conta] pasta não apagada", ctx.conta.id, e));
    for (const m of membros) {
      const outras = await db.membro.count({ where: { usuarioId: m.usuarioId } });
      if (outras === 0) await db.usuario.delete({ where: { id: m.usuarioId } });
    }
  });
  if (r.erro) return r;
  await encerrarSessao();
  redirect("/?conta=excluida");
}

export async function rodarAvisosAgora(): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigir("gerenciar_conta");
    const r = await rodarAvisos({ contaId: ctx.conta.id });
    revalidatePath("/app/avisos");
    return { ok: `Verificação feita nesta conta: ${r.prazos} contratos com prazo, ${r.dataBase} datas-base de convenção, ${r.semanais} resumos semanais, ${r.apostilamento} alertas de apostilamento.` };
  });
}

export async function encerrarOutrasSessoes(): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigirUsuario();
    const r = await db.sessao.deleteMany({ where: { usuarioId: ctx.usuario.id, id: { not: ctx.sessaoId } } });
    revalidatePath("/app/configuracoes");
    return { ok: r.count ? `${r.count === 1 ? "1 sessão encerrada" : `${r.count} sessões encerradas`}.` : "Não havia outras sessões abertas." };
  });
}

/** "Exportar tudo" em segundo plano: avisa no sino quando terminar. */
export async function exportarEmFundo(): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigir("gerenciar_conta");
    const rodando = await db.trabalhoFundo.findFirst({ where: { contaId: ctx.conta.id, tipo: "EXPORTAR", status: "RODANDO" } });
    if (rodando) return { ok: "A exportação já está em andamento. Avisamos no sino quando terminar." };
    const t = await db.trabalhoFundo.create({ data: { contaId: ctx.conta.id, usuarioId: ctx.usuario.id, tipo: "EXPORTAR", status: "RODANDO" } });
    // L15: a exportação roda no worker (fila), fora da requisição
    await enfileirar("EXPORTAR", { trabalhoId: t.id, contaId: ctx.conta.id }, { chave: `exportar:${t.id}` });
    revalidatePath("/app", "layout");
    return { ok: "Exportação iniciada. Você pode continuar usando o sistema; avisamos no sino quando terminar." };
  });
}

export async function salvarLogo(_: Resultado, fd: FormData): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigir("gerenciar_conta");
    if (ctx.conta.tipo !== "ASSESSORIA") return { erro: "O logo nos PDFs é do plano para assessorias." };
    const arquivo = fd.get("arquivo");
    if (!(arquivo instanceof File) || arquivo.size === 0) return { campos: { arquivo: "Escolha o arquivo do logo (PNG ou JPG)." } };
    if (!["image/png", "image/jpeg"].includes(arquivo.type)) return { campos: { arquivo: "Envie o logo em PNG ou JPG." } };
    if (arquivo.size > 2 * 1024 * 1024) return { campos: { arquivo: "O logo precisa ter até 2 MB." } };
    const { salvarArquivo, apagarArquivo } = await import("@/lib/storage");
    const s = await salvarArquivo(ctx.conta.id, arquivo);
    if (ctx.conta.marcaLogo) await apagarArquivo(ctx.conta.marcaLogo).catch(() => {});
    await db.conta.update({ where: { id: ctx.conta.id }, data: { marcaLogo: s.caminho } });
    await registrarHistorico(ctx, "Trocou o logo dos PDFs");
    revalidatePath("/app/configuracoes");
    return { ok: "Logo salvo. Ele aparece nos próximos PDFs gerados." };
  });
}

export async function removerLogo(): Promise<Resultado> {
  return tentar(async (): Promise<Resultado | void> => {
    const ctx = await exigir("gerenciar_conta");
    if (ctx.conta.marcaLogo) {
      const { apagarArquivo } = await import("@/lib/storage");
      await apagarArquivo(ctx.conta.marcaLogo).catch(() => {});
    }
    await db.conta.update({ where: { id: ctx.conta.id }, data: { marcaLogo: null } });
    revalidatePath("/app/configuracoes");
    return { ok: "Logo removido." };
  });
}

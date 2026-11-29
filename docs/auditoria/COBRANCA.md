# Cobrança e assinatura: política e auditoria (P0)

Branch `auditoria-total`. Código: `src/lib/assinatura.ts` (regras puras), `src/lib/cobranca-servidor.ts` (transações), `src/lib/cobranca.ts` (gateway), `src/app/api/cobranca/asaas/route.ts` (webhook), `src/app/app/configuracoes` (tela e ações). Migração aditiva `20261124120000_protecao_financeira`.

## Defeitos encontrados (antes)

| # | Defeito | Evidência | Consequência |
|---|---|---|---|
| C1 | Escolher **Grátis** mudava o plano na hora, mesmo com período pago | `configuracoes/acoes.ts` (ramo `GRATIS`) | Cliente perdia o que já tinha pago (anual inclusive) |
| C2 | Cobranças em aberto **não eram canceladas** no cancelamento | idem | Cliente pagava depois e não recebia nada; vencimentos deixavam a conta Grátis em atraso, carência e **somente leitura** |
| C3 | **Plano pago nunca vencia** | não havia período nem renovação | Um pagamento = plano para sempre (perda de receita) |
| C4 | Estorno não mexia no acesso | `aplicarEvento` (ESTORNADO) | Estorno integral mantinha o plano pago |
| C5 | Idempotência do webhook fora da transação | `processarEventoPagamento` | Duas entregas simultâneas: uma falhava com 500 (o Asaas reenviava) |
| C6 | Eventos fora de ordem sem regra | idem | Ex.: vencimento depois do pagamento contava tentativa |
| C7 | Botões "Simular pagamento" em produção sem Asaas | `configuracoes/page.tsx` | Qualquer cliente "pagaria" o próprio plano |
| C8 | Compra nunca paga levava a conta à carência e somente leitura | régua aplicada a qualquer fatura | Cliente punido por uma cobrança de algo que nunca recebeu |

Confirmado no código: a Equapar usa só **cobranças avulsas** (`/payments`) no Asaas. **Não há assinatura recorrente** (`/subscriptions`): a renovação é gerada pela própria Equapar.

## Política em vigor (depois)

- **Acesso pago = períodos efetivamente pagos.** Cada fatura diz o que compra (plano, ciclo, período). O plano da conta é recalculado a partir das faturas pagas (`direitoDeAcesso`, `planoEfetivo`). Escolher um plano nunca libera nada antes do pagamento.
- **Compra/upgrade:** abre a cobrança; o período começa no pagamento. O período anterior **não vira crédito automático** (decisão comercial pendente; a tela avisa antes de confirmar).
- **Downgrade entre planos pagos** e **troca de ciclo:** valem na renovação.
- **Cancelamento (fica "sem plano", GRATIS no banco; não existe plano grátis desde 29/11/2026):**
  - com período pago em andamento: cancela a **renovação**; o acesso pago segue até o fim do período; a data e as consequências aparecem antes de confirmar; pode ser desfeito até a data ("Manter a assinatura");
  - sem período pago: sem plano na hora.
  - Dados, documentos, histórico e exportação ficam preservados em todos os casos.
- **O que é cancelado:** só fatura em aberto cujo período **ainda não começou** (compra não paga ou renovação futura). Fatura cujo período já começou corresponde a serviço prestado: continua devida.
- **Renovação:** gerada 7 dias antes do fim do período (rotina de hora em hora no worker e no cron), uma por período (trava por conta), com o valor recalculado pelos postos ativos naquele dia. Paga com atraso, mantém a continuidade (o período começa no fim do anterior).
- **Atraso:** a régua existente (3 tentativas, carência de 15 dias, depois somente leitura) vale só para fatura **devida**. Conta sem plano e sem fatura devida nunca fica em atraso.
- **Pagamento depois do cancelamento:** registrado como pago, **não compra período** e fica marcado para devolução (`revisao = PAGA_APOS_CANCELAMENTO`).
- **Estorno integral:** o período daquela fatura deixa de contar; os outros períodos pagos continuam (ex.: estornar um upgrade não tira o anual já pago).
- **Estorno parcial:** acesso mantido, valor registrado, marcado para revisão humana.
- **Contestação (chargeback):** acesso mantido até a decisão, marcado para revisão.

## Webhook

1. Token `asaas-access-token` conferido em tempo constante antes de ler o corpo.
2. Evento sem `id` é recusado (400).
3. Numa transação: `INSERT … ON CONFLICT DO NOTHING` do id do evento (a mesma entrega, mesmo simultânea, vale uma vez); `SELECT … FOR UPDATE` da fatura; transição monotônica (fora de ordem não desfaz); recálculo do plano; resultado gravado no evento (rastreio e reconciliação; "fatura-nao-encontrada" fica registrado).
4. Eventos tratados: `PAYMENT_CONFIRMED`/`RECEIVED`, `OVERDUE`, `REFUNDED`, `PARTIALLY_REFUNDED`, `DELETED`, `RESTORED`, `CHARGEBACK_REQUESTED`. Os demais respondem 200 sem efeito.

## Testes

- `src/lib/assinatura.test.ts`: 21 casos das regras puras (período, transições, fora de ordem, estornos, acesso, previsão).
- `src/lib/assinatura.db.test.ts` (banco): compra; **5 entregas simultâneas do mesmo evento aplicadas uma vez**; vencimento depois do pagamento; troca de plano antes de pagar; cancelamento com período pago (acesso até a data, renovação cancelada, pagamento posterior não reativa, Grátis depois da data, dados e faturas preservados); desfazer o cancelamento; Grátis sem período (cobrança antiga vencida não deixa a conta somente leitura); downgrade Assessoria → Carteira na renovação; **renovação rodando duas vezes ao mesmo tempo gera uma fatura**; renovação devida não paga entra na régua e não é cancelada; pagamento atrasado mantém continuidade; estorno parcial e integral; estorno de upgrade preserva o anual.
- `src/lib/cobranca.test.ts`: eventos novos, `DELETE /payments/{id}` no Asaas, simulação proibida em produção.

## Riscos residuais e decisões pendentes (do dono)

- **Crédito proporcional em upgrade:** hoje não há (regra explícita). Decidir se converte o período restante em desconto.
- **Devolução** de pagamento após cancelamento e de estorno parcial: feita à mão no Asaas; a tela mostra a marcação.
- **Dados de cartão salvo / cobrança automática:** a renovação gera cobrança avulsa (Pix, boleto ou cartão na hora). Migrar para `/subscriptions` do Asaas só se o dono quiser débito automático.
- Testado em simulação e com cliente HTTP falso. **Falta testar com o sandbox do Asaas** (chave de sandbox e webhook apontando para um ambiente público).

## Revisão independente do código (segunda rodada) e correções

Um revisor sem contexto das minhas conclusões auditou o código de cobrança e de IA e encontrou falhas reais, todas corrigidas e cobertas por testes de banco:

| Achado | Sev. | Correção |
|---|---|---|
| Renovação devida e nunca paga mantinha o plano pago para sempre (a régua só andava a cada aviso de vencimento, e o Asaas avisa uma vez) | P0 | A régua anda pelo calendário a partir do início do período devido (atrasada → carência em 10 dias → somente leitura em 25), na rotina de hora em hora |
| Renovação cuja criação no gateway falhou nunca era refeita | P0 | A rotina recria a cobrança de renovação sem `gatewayId` |
| Dois cliques criavam duas cobranças no Asaas (a trava cobria só o banco) | P0 | A chamada ao gateway acontece dentro da trava da conta; a fatura igual devolve a mesma cobrança |
| Pagamento de cobrança duplicada passava em silêncio | P0 | Marcado `PAGAMENTO_DUPLICADO` para devolução |
| Upgrade pago depois de uma renovação já paga era desfeito na virada | P1 | Em períodos sobrepostos vale o plano maior; a renovação paga sobreposta é marcada `RENOVACAO_PAGA_SOBREPOSTA` |
| Abrir (sem pagar) um upgrade desfazia o cancelamento | P1 | Cancelamento e mudança agendada só caem quando a compra é paga |
| Backfill podia rebaixar clientes antigos para Grátis | P1 | Só períodos ainda válidos recebem data; pagamento antigo deixa o plano como manual |
| Eventos de faturas diferentes da mesma conta podiam gravar plano desatualizado | P2 | O recálculo trava a linha da conta |
| Cancelamento/mudança concorrendo com a rotina de renovação | P2 | Todas as decisões de cobrança usam a mesma trava por conta |
| Mudança agendada nunca limpa quando já coberta | P2 | Limpa quando a data passou e há período pago |
| "Restaurada" no gateway reabria cobrança que o cliente cancelou | P2 | Ignorada quando o cancelamento foi da Equapar |
| Vencimento de compra nunca iniciada mandava e-mail de atraso | P2 | Régua só para fatura devida |
| Rotina atrasada deixava a conta cair para Grátis sem renovação | P2 | A renovação é gerada antes do recálculo, mesmo atrasada |

## Compatibilidade com o Asaas

A Equapar cria apenas cobranças avulsas (`POST /payments`, com `externalReference` = id da fatura) e remove as que deixam de ser devidas (`DELETE /payments/{id}`). Não usa `/subscriptions`. Se alguém criar uma assinatura manualmente no painel do Asaas para um cliente da Equapar, os pagamentos dela chegam ao webhook sem fatura correspondente: ficam registrados como "fatura-nao-encontrada" e **não liberam nada**, mas o cliente seria cobrado duas vezes (pela assinatura e pela renovação da Equapar). Regra operacional: **não criar assinaturas no painel do Asaas** para clientes da Equapar. Devoluções (pagamento após cancelamento, duplicado, renovação sobreposta, estorno parcial) continuam manuais, com a marcação na fatura; nenhum crédito proporcional é gerado automaticamente.

## Rodada final: compras que a tela não executa (análise manual)

Decisão conservadora autorizada pelo dono: sem política de crédito aprovada, nenhuma cobrança ambígua é feita pela tela.

| Situação | Comportamento |
|---|---|
| Upgrade (ou qualquer compra) com período pago em andamento | A previsão explica o período pago, não mostra preço e oferece contato; o servidor recusa a compra mesmo se a tela for contornada (conferido com a conta travada). A equipe combina e registra a compra à mão (`abrirCobrancaDoPlano` com `analiseManual`). |
| Renovação vencida e devida em aberto | Compra nova recusada: cobraria o mesmo período duas vezes. A pessoa paga a renovação; a mudança de plano fica para depois. |
| Downgrade ou troca de ciclo | Agendados para a renovação, sem cobrança agora. |
| Cancelamento | No fim do período pago, desfazível até a data. |

Testes: `assinatura.db.test.ts` ("Revisão final: sem cobrança ambígua pela tela").

## Plano obrigatório, Piloto comprável e pacote da jornada (29/11/2026)

Decisões do dono em 29/11/2026: não há plano grátis; o Piloto se contrata sozinho (ou pela equipe); a jornada entra no anual
ou como pacote por contrato. Código: `src/lib/acesso-plano.ts` (regras), `src/lib/assinatura.ts` (`preverMudanca`,
`fimDoPeriodo`), `src/lib/cobranca-servidor.ts` (`abrirCobrancaDoPlano`, `abrirCobrancaPacoteJornada`, `temPacoteJornada`),
`scripts/cobranca-manual.ts` (comando da equipe). Testes: `src/lib/plano-obrigatorio.db.test.ts`.

**Com `COBRANCA_EXIGIR_PLANO=true`** (ligado em produção em 29/11/2026):

| Situação | Pode | Não pode |
|---|---|---|
| Sem plano (conta nova ou cancelada) | Ver carteira, prazos e convenções; importar do PNCP; acompanhar pedidos já gerados (protocolo, resposta, apostila, notas, recebimento) e receber os avisos desses pedidos; pagar e exportar | Começar ou gerar pedido; avisos de prazo (60/30/7, data-base, jornada) e resumo semanal; IA |
| Piloto (R$ 1.500, acesso de 60 dias) | 1 pedido de repactuação gerado, de um contrato com até 50 postos (ou o combinado na fatura); rascunhos à vontade até gerar; o pedido gerado é acompanhado depois dos 60 dias | 2º pedido, lote, contrato acima do limite; jornada sem o pacote |
| Carteira / Assessoria | Pedidos sem limite | Jornada só no anual ou com o pacote do contrato |

- Demonstração e equipe interna (`PAINEL_EMAILS`) não são bloqueadas.
- O bloqueio aparece antes do clique: faixa no topo da conta sem plano, página "Novo pedido" e passo 5 ("Gerar"). O servidor confere de novo em `criarPedido`, `iniciarPedidosEmLote` e `gerarPedido`.

**Piloto:**
- Compra em Configurações › Cobrança (só quem nunca teve Piloto e não tem plano pago em andamento). Fatura com `plano=PILOTO`, `ciclo="PILOTO"`; pago, período de `PRECOS.pilotoAcessoDias` (60) dias e `pilotoInicio` marcado. Não renova.
- Do Piloto em andamento para Carteira ou Assessoria: compra na hora (as outras trocas com período pago continuam combinadas com a equipe). No anual em até 60 dias do início do Piloto, o valor do Piloto é abatido uma vez (`abatimentoDoPiloto`).
- Fora da garantia de 30 dias (é projeto, termos §7). Sem "cancelar a renovação": termina sozinho.
- Acima de 50 postos ("sob consulta"): a equipe abre com `scripts/cobranca-manual.ts piloto <email> --valor V --postos N`; o limite combinado fica na oferta da fatura e vale na regra.

**Pacote Jornada 40 horas:**
- Incluído em Carteira ou Assessoria no ciclo anual. Nos demais, compra por contrato no passo 5 do pedido da jornada (só o Dono) ou pela equipe (`cobranca-manual.ts jornada <email> <contrato> [--valor V]`).
- Preço pela faixa de postos do contrato (`PRECOS.jornada40Faixas`: R$ 1.490 até 30, R$ 2.490 até 100, desde 29/11/2026); acima, sob consulta (só a equipe abre, com valor combinado).
- Fatura com `produto="JORNADA40"` e `contratoId`, sem plano e sem período: o pagamento só registra; o direito é "fatura PAGA do pacote daquele contrato" (estorno integral tira). A compra de plano não cancela o pacote em aberto, e o pacote em aberto não trava a renovação.

**Pontos para o advogado:** o acesso de 60 dias do Piloto e o pacote da jornada aparecem na oferta aceita na compra (termos, §1), mas não estão escritos nos termos (§7 fala do Piloto sem prazo; a jornada não é citada).

## Preços revistos e Piloto acompanhado (29/11/2026)

Revisão de preços do conselho (`D:\Equapar\Conselho\5-precos-29-11.md`), opção 1 escolhida pelo dono (mudar em duas fases):
- **Publicado agora (comercial, termos §1):** Carteira R$ 6 por posto, mínimo R$ 497; pacote Jornada R$ 1.490 / R$ 2.490.
- **Piloto acompanhado** com o mesmo preço e o mesmo crédito do §7 dos termos (R$ 1.500, crédito integral no anual em 60 dias). Agora inclui sessão de abertura e sessão de trabalho em até `PRECOS.pilotoSessaoDiasUteis` (7) dias úteis.
- **Piloto pago:** `avisarInicioPiloto` avisa a equipe (`PAINEL_EMAILS`) para agendar a sessão e manda ao Dono a lista do que separar.
- **Esperando o advogado** (`D:\Equapar\Conselho\Pedido ao advogado - preços e garantia (29-11-2026).md`):
  - Piloto a R$ 1.900 / R$ 2.900 com crédito de R$ 1.000 em 30 dias;
  - garantia condicionada a nenhum pedido emitido, com garantia de correção depois e aviso em tela antes de gerar;
  - permanência mínima de 3 meses no mensal;
  - Assessoria a R$ 1.997.
- **Brecha conhecida até lá:** a garantia (§3) devolve tudo mesmo depois de gerado o pedido.

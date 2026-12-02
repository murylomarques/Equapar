# Mudanças

Registra principalmente mudanças de **regra de cálculo** (versão em `VERSAO_REGRA`, `src/lib/calculo/motor.ts`) e de comportamento que o cliente percebe.

## Números e rascunho (01/12/2026)

### Regra de cálculo

- Nenhuma mudança: a versão da regra continua a mesma.

### Comportamento

- **Regra única de número** (`src/lib/numero-br.ts`): "1800.00" é 1800 (nunca 180000), "1.800,00" segue o padrão brasileiro e "1.800" isolado não é adivinhado (a pessoa confirma). Usada na importação de Excel, nas sugestões da convenção e no painel interno.
- **Sugestões da convenção**: "1.800" não vira mais R$ 1,80; percentual guarda até 4 casas (8,3333); reais até 2.
- **Painel interno**: custo de aquisição "1800.00" não vira mais 180000, e salvar de novo sem editar não multiplica o valor.
- **Rascunho dentro do arquivo**: documento sem versão aprovada (memória, ofício PDF/Word, planilha, fundamentação, retroativo, minuta) sai com "RASCUNHO — NÃO APROVADO" no próprio conteúdo, em todas as páginas e abas; no pacote rascunho, cada arquivo leva RASCUNHO no nome.
- **Selo "MEMÓRIA APROVADA"** só aparece na versão final (aprovação com assinatura do cálculo e versão registrada).

## Preços revistos (29/11/2026, noite)

- Carteira: **R$ 6 por posto, mínimo R$ 497** (era R$ 4 e R$ 297). Pacote Jornada: **R$ 1.490 / R$ 2.490** (era R$ 990 / R$ 1.990). Anual segue 12 pelo preço de 10.
- **Piloto acompanhado**, com o mesmo preço e o mesmo crédito: sessão de abertura e sessão de trabalho com a equipe em até 7 dias úteis. Pago o Piloto, a equipe é avisada para agendar, e o Dono recebe o que separar.
- Preço do Piloto, garantia e permanência no mensal: esperando o advogado.

## Plano obrigatório (29/11/2026)

### Regra de cálculo

- Nenhuma mudança: a versão da regra continua a mesma.

### Comportamento

- **Não há plano grátis.** A conta sem plano vê a carteira e os prazos e acompanha pedidos já gerados; montar e gerar pedidos, avisos de prazo e IA exigem o Piloto ou a assinatura. Faixa no topo, "Novo pedido" e passo 5 mostram o caminho antes do clique.
- **Piloto comprável** em Configurações › Cobrança: R$ 1.500 pelo primeiro pedido (contrato de até 50 postos), acesso de 60 dias, abatido no anual em até 60 dias. Do Piloto para a Carteira, na hora.
- **Pacote Jornada 40 horas** por contrato no passo 5 (R$ 990 até 30 postos, R$ 1.990 até 100); incluído no anual.
- **Comando da equipe** `scripts/cobranca-manual.ts` (Piloto e pacote, com valor combinado quando é sob consulta).
- **Leitura de PDF com IA ligada** (planilha e convenção), com precisão medida em documentos fictícios e cotas por plano.
- Textos: "conta grátis" sai do cadastro e dos planos; o Raio-X segue como consulta grátis, sem ser plano.

## Fase 2 (13/11/2026)

### Regra de cálculo

- **Versão da regra continua `IN05-2017-AnexoVII-D/v1`** para todos os motivos existentes: nenhum número muda.
- **Novo motivo "Mudança de lei: jornada (EC 141/2026)"**, com regra própria e escolha obrigatória de cenário em cada pedido:
  - manter as horas de serviço: linhas em R$ da planilha atual × jornada antes ÷ jornada depois (44 ÷ 40 = 1,10); percentuais e tributos acompanham pelo motor;
  - reduzir as horas: valor mensal igual, horas por posto reduzidas na proporção.
  Datas da emenda em configuração, a confirmar com o jurídico. Os dados da jornada e o cenário entram na assinatura do cálculo.
- **Leitura da convenção com IA**: a IA só sugere; o número que entra é o que a pessoa confirmou, com a cláusula e a página como fonte.

### Comportamento

- Celular: barra com Pedidos e "Mais"; Hoje compacto; passos com barra de progresso; memória por cartão e por módulo.
- Carteira em 5 colunas, filtro "Afetados pela jornada de 40 horas" e pedidos da jornada em lote.
- Recurso depois do indeferimento e novo pedido a partir dele; documentos com versão; Recuperado com a Equapar; histórico do órgão na conta.
- Raio-X com valor global do PNCP e tempo até o fim da vigência (sem estimativa).
- Painel interno: custo de aquisição, margem, minutos de trabalho humano e pesquisa de Sean Ellis.

## Branch `produto-pronto` (12/11/2026)

### Regra de cálculo

- **Versão da regra continua `IN05-2017-AnexoVII-D/v1`**: nenhum número muda com o padrão.
- **L11**: o retroativo ganhou opções por pedido, todas desligadas por padrão:
  - "Data final da contagem": data informada (padrão), data do protocolo ou data do apostilamento;
  - "Mês incompleto": dias corridos (padrão) ou mês de 30 dias.
  A escolha aparece na memória, no PDF e no ofício e entra na assinatura do cálculo só quando difere do padrão.
- **C2.3**: a aprovação da memória guarda a assinatura (SHA-256) da base do cálculo; mudar a base desfaz a aprovação.
- **C3**: a diferença gravada para listas e painéis é recalculada a cada mudança, igual à dos documentos.

### Comportamento

- Fase 0 completa: 8 falhas bloqueadoras (C1–C8), 12 itens de segurança (S1–S12) e 17 de lógica (L1–L17). Ver `docs/produto-pronto/RELATORIO.md`.
- Fase 1: armazenamento S3, saúde, logs com id da requisição, alerta de erro, painel interno, documentação.

## Redesenho de UX (`redesenho-ux`)

Sem mudança de regra de cálculo. Ver `docs/redesenho/RELATORIO.md`.

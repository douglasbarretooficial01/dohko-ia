# Dohko IA

A IA de trabalho da Dohko Technology:

- **Chat multimodelo**: GPT, Claude e Gemini num só lugar. O **Dohko One** escolhe o modelo certo para cada pedido (rápido e barato para o simples, forte para análise e código).
- **Construtor de apps**: a pessoa descreve um app e recebe um app web funcionando, com prévia ao vivo (computador e celular), versões, código e download.
- **Correção automática grátis**: se o app quebra na prévia (erro de JavaScript), a Dohko percebe e conserta sozinha, sem cobrar créditos (uma tentativa por versão).
- **Publicar com um clique**: o app ganha um link público (`/p/nome-do-app`) que qualquer pessoa abre. Editar o app não muda o que está no ar até você clicar em "Atualizar".
- **Anexos no chat**: PDF, Word (.docx), Excel (.xlsx), CSV, TXT, Markdown, JSON e imagens (PNG, JPG, WebP). Arraste para o chat, cole uma imagem ou use o 📎.
- **Especialistas**: assistentes com instruções, modelo padrão e base de conhecimento (até 20 documentos) da empresa. Há modelos prontos (copywriter, analista financeiro, atendimento, social media). Toda a equipe usa.
- **Equipe**: o dono gera links de convite (válidos por 7 dias, 1 pessoa cada). Todos compartilham créditos e especialistas; as conversas de cada um são privadas. Quem participa de mais de uma empresa troca de workspace no menu.
- **Créditos em reais**: o custo estimado aparece antes de enviar; a cobrança é pelo custo real, com margem; créditos grátis diários, planos e recargas pelo Stripe.
- **Plano Business**: privacidade reforçada (só provedores de IA que não guardam nem treinam com os dados), login corporativo com Google Workspace ou Microsoft 365, limite de créditos por pessoa e histórico de auditoria.
- **Painel de uso e margem** (para administradores): receita, custo real de IA, margem por modelo e por dia, usuários e assinaturas.

Stack: Node 22 + TypeScript + Fastify + Postgres 16 + React (Vite), tudo num Docker Compose. O mesmo comando roda no MacBook e na VPS.

---

## 1. Rodar no MacBook

**Pré-requisito:** [OrbStack](https://orbstack.dev) (ou Docker Desktop) instalado.

```bash
cd ~/dohko-ia
./scripts/setup-mac.sh
```

O script abre o OrbStack, cria o `.env` com chaves novas, sobe o banco e a API, e abre **http://localhost:3000** no navegador. Crie sua conta e use.

Sem chave de IA, o sistema roda em **modo simulado**: respostas e apps de exemplo, sem custo, bons para testar a interface e os créditos.

### Atualizar para a última versão

```bash
cd ~/dohko-ia && sh scripts/update-mac.sh
```

Baixa a versão mais nova do GitHub, mantém o seu `.env` e o banco, recompila e reinicia.

### Painel de administração

No `.env`, coloque seu e-mail em `ADMIN_EMAILS=voce@empresa.com` (vários separados por vírgula) e rode `docker compose up -d`. O link **📊 Painel de uso e margem** aparece no menu lateral.

### Ligar a IA de verdade

Cole as chaves que quiser em `sh scripts/configurar.sh` (passo 1/6). Todas são opcionais e podem ser combinadas:

| Chave | Onde criar | O que liga |
|---|---|---|
| Anthropic (`sk-ant-…`) | [console.anthropic.com](https://console.anthropic.com) (*Billing* e *API Keys*) | Claude Haiku e Claude Sonnet, busca na web do Claude |
| OpenAI (`sk-…`) | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) | GPT Luna, Terra e Sol, busca na web, imagens GPT Image |
| Google Gemini (`AIza…`) | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) (ative o faturamento) | Gemini Flash e Carbon, Busca Google, imagens Nano Banana |
| OpenRouter (`sk-or-…`) | [openrouter.ai/keys](https://openrouter.ai/keys) | Todos os modelos numa conta só, mais FLUX, Seedream e Recraft |

Cada modelo vai primeiro pela chave direta do fornecedor dele (sem a taxa do OpenRouter). Se ela falhar antes de começar a responder (fora do ar, limite, chave recusada), a Dohko tenta sozinha pelo OpenRouter. Modelos sem nenhuma chave que os atenda somem do menu, e o Dohko One escolhe entre os que sobraram. Para não depender do OpenRouter, basta ter as três chaves diretas; com o OpenRouter junto, ele vira a reserva.

A assinatura Claude Pro/Max não serve aqui: apps precisam de uma chave de API, paga por uso.

Pelo OpenRouter, o custo real de cada resposta vem dele. Pelas chaves diretas, o motor de créditos calcula pelos tokens e pela tabela de preços do catálogo (imagens pelo custo estimado de cada modelo), sempre com a margem configurada.

### Recuperação de senha (e-mail)

O link "Esqueci minha senha" envia um e-mail com um link de uso único (vale 1 hora). Para enviar de verdade, crie uma chave no [Resend](https://resend.com/api-keys), verifique o domínio de envio e preencha `RESEND_API_KEY` e `MAIL_FROM` no `.env`. Sem a chave, o link aparece no log:

```bash
docker compose logs api | grep redefinir
```

### Tabela de preços

| Plano | Mensal | Anual (2 meses grátis) | Créditos/mês | R$ por crédito | Recarga (R$/crédito) |
|---|---|---|---|---|---|
| Basic | R$ 49 | R$ 490 | 50 | 0,98 | 1,13 |
| Pro | R$ 99 | R$ 990 | 110 | 0,90 | 1,04 |
| Business | R$ 199 | R$ 1.990 | 240 | 0,83 | 0,95 |
| Enterprise | R$ 249 | R$ 2.490 | 320 | 0,78 | 0,89 |

O crédito fica mais barato a cada plano. Business e Enterprise têm os recursos Business (privacidade reforçada, limite por pessoa, auditoria e login corporativo). A tabela fica em `PLAN_TABLE` (`src/credits/plans.ts`); `test/pricing.test.ts` garante que o R$/crédito cai a cada plano e que a margem sobre a IA não fica abaixo de 55%.

### Login corporativo (Business)

1. **Google:** no [Google Cloud Console](https://console.cloud.google.com/apis/credentials), crie um "ID do cliente OAuth" do tipo aplicativo da Web, com a URI de redirecionamento `{APP_URL}/api/auth/sso/google/callback`.
2. **Microsoft:** no [Entra ID](https://entra.microsoft.com) → Registros de aplicativo, registre um app para "contas em qualquer diretório organizacional", com a URI de redirecionamento (Web) `{APP_URL}/api/auth/sso/microsoft/callback`, e crie um segredo do cliente.
3. Preencha `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID` e `MICROSOFT_CLIENT_SECRET` no `.env` e rode `docker compose up -d`.
4. O dono do workspace Business entra pelo botão do Google ou da Microsoft com o e-mail da empresa (isso comprova o domínio) e liga o login corporativo em **Equipe → Login corporativo**.

### Conferir os modelos

```bash
npm install && npm run check:models
```

Compara o catálogo com a lista pública do OpenRouter: avisa se algum modelo saiu do ar, se o preço mudou e mostra os lançamentos mais novos de cada fornecedor.

### Comandos úteis

```bash
docker compose logs -f api            # ver o que a API está fazendo
docker compose down                   # parar tudo
docker compose up -d --build          # subir de novo (depois de atualizar o código)
```

### Desenvolvimento (hot reload)

```bash
npm install && npm --prefix web install
docker compose up -d db
npm run dev          # API em :3000
npm run dev:web      # interface em :5173 (repassa /api para a :3000)
```

### Testes

```bash
docker compose exec db createdb -U dohko dohko_test
TEST_DATABASE_URL=postgresql://dohko:dohko@localhost:5432/dohko_test npm test
```

---

## 2. Chaves (IA, pagamentos, e-mail, login corporativo)

O jeito mais fácil é o configurador, que pergunta cada chave, testa na hora e grava no `.env` (sem mostrar o que você digita):

```bash
sh scripts/configurar.sh
```

O **📊 Painel → Status da configuração** mostra o que falta para vender. Detalhes do Stripe:

1. Coloque a chave `sk_test_…` em `STRIPE_SECRET_KEY`. Não precisa cadastrar produtos nem preços: o checkout monta o preço em R$ a partir da tabela.
2. No Mac, encaminhe os webhooks com o [Stripe CLI](https://docs.stripe.com/stripe-cli):
   ```bash
   stripe login
   stripe listen --forward-to localhost:3000/webhooks/stripe
   ```
   Copie o `whsec_…` exibido para `STRIPE_WEBHOOK_SECRET` e rode `docker compose up -d`.
3. No app, clique em **Ver planos → Assinar** e pague com o cartão de teste `4242 4242 4242 4242`. Os créditos do plano entram assim que o Stripe confirma.

---

## 3. Subir na VPS

Use uma VPS **só para a Dohko IA** (Ubuntu 24.04, 2 GB de RAM ou mais) e aponte um domínio (registro A, por exemplo `ia.dohko.com.br`) para o IP dela. Depois, na VPS:

```bash
curl -fsSL https://raw.githubusercontent.com/douglasbarretooficial01/dohko-ia/main/scripts/instalar-vps.sh -o instalar-vps.sh
sudo sh instalar-vps.sh ia.dohko.com.br voce@dohko.com.br
```

O instalador confere o domínio, instala o Docker, baixa o código em `/opt/dohko-ia`, gera o `.env` de produção com segredos novos, sobe banco + API + Caddy (HTTPS automático) e agenda o backup diário em `/var/backups/dohko` (14 dias). Ele **para sem mexer em nada** se as portas 80/443 já estiverem em uso por outro sistema, e só libera portas no firewall se o `ufw` já estiver ativo.

Em seguida, configure as chaves de produção (IA, Stripe **live**, Resend, login corporativo):

```bash
cd /opt/dohko-ia && sh scripts/configurar.sh
```

No Stripe, crie o webhook `https://ia.dohko.com.br/webhooks/stripe` (eventos `invoice.paid`, `checkout.session.completed`, `customer.subscription.deleted`). Confira tudo em **📊 Painel → Status da configuração**.

**Atualizar:** `cd /opt/dohko-ia && git pull && docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build`

---

## 4. Onde ajustar

| O quê | Onde |
| :- | :- |
| Modelos disponíveis e IDs no OpenRouter | `src/llm/models.ts` ou `DOHKO_MODELS` no `.env` |
| Qual modelo o Dohko One usa em cada nível | `TIER_DEFAULT` em `src/llm/models.ts` ou `DOHKO_TIER_DEFAULT` |
| Regras do Dohko One (quando usar modelo forte) | `src/llm/router.ts` |
| Personalidade da IA e regras do construtor | `src/llm/prompts.ts` |
| Margem, valor do crédito, créditos diários, validades | `CONFIG` em `src/credits/config.ts` |
| Planos e preço da recarga em R$ | `PLAN_TABLE` em `src/credits/plans.ts` |
| Câmbio | `USD_TO_BRL` no `.env` |

---

## 5. Arquitetura

```
web/                 interface (React + Vite), servida pela própria API em produção
src/
  routes/user.ts     /api: conta, conversas, chat em streaming, construtor, anexos, publicação, painel, cobrança
  routes/sso.ts      login corporativo (Google Workspace / Microsoft 365)
  audit.ts           histórico de auditoria
  routes/experts.ts  especialistas e base de conhecimento
  routes/team.ts     convites, membros e troca de workspace
  uploads.ts         leitura de PDF, Word, Excel, CSV, texto e imagens
  llm/               catálogo de modelos, Dohko One, provedores (Anthropic, OpenAI, Gemini, OpenRouter, com troca automática), modo simulado, prompts
  credits/           motor de créditos (preço, reserva, cobrança, ledger)
  billing/           Stripe (checkout, recarga, webhooks)
  app.ts             servidor HTTP, rotas internas e entrega do front
  jobs.ts            expiração de créditos e reservas órfãs (a cada 15 min)
migrations/          SQL versionado (aplicado automaticamente ao subir)
test/                unitários + integração com Postgres + provedor
```

**Fluxo de uma mensagem:** estimativa de custo (mostrada ao digitar) → reserva de créditos (bloqueia com aviso se faltar saldo) → resposta em streaming → cobrança do custo real informado pelo provedor → devolução do que sobrou da reserva. Se o modelo falhar sem responder, nada é cobrado.

**Segurança dos apps publicados:** a página `/p/...` é servida com `Content-Security-Policy: sandbox`, ou seja, numa origem isolada. Um app publicado não consegue usar a sessão nem chamar a API de quem está logado na Dohko.

**Rotas internas** (`/workspaces`, `/actions`, `/plans`, `/billing/*`) continuam disponíveis com o header `x-api-key`, para outros serviços da Dohko usarem o motor de créditos.

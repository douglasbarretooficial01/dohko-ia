# Dohko IA

IA de trabalho para PMEs brasileiras (concorrentes diretos: Lovable e Adapta One). Um app único com:
chat multimodelo com roteador automático (Dohko One), construtor de apps com prévia e publicação,
especialistas com base de conhecimento, equipes, anexos, créditos em reais e painel de margem.

Idioma: **tudo que o usuário vê é em português do Brasil** (interface, mensagens de erro exibidas, prompts dos modelos, README). Código e nomes de variáveis em inglês.

## Comandos

```bash
docker compose up -d --build                # sobe Postgres + API (que também serve o front) em :3000
docker compose logs -f api                  # logs
npm run dev                                 # API com hot reload (com `docker compose up -d db`)
npm run dev:web                             # front em :5173, repassa /api para :3000
npm run typecheck && (cd web && npx tsc --noEmit)
npm run check:models                        # confere o catálogo contra a lista pública do OpenRouter (IDs, preços, imagem)
sh scripts/configurar.sh                    # pergunta, testa e grava as chaves no .env (Anthropic, OpenAI, Gemini, OpenRouter, Stripe, Resend, SSO, admins)
sudo sh scripts/instalar-vps.sh <domínio> <email>   # instalação na VPS (para se 80/443 estiverem ocupadas; não ativa firewall)
TEST_DATABASE_URL=postgresql://dohko:dohko@localhost:5432/dohko_test npm test   # criar antes: docker compose exec db createdb -U dohko dohko_test
```

Sempre rode typecheck (API e web) e a suíte completa com `TEST_DATABASE_URL` antes de dizer que algo está pronto. Sem `TEST_DATABASE_URL`, os testes de integração são pulados silenciosamente.

Provedor de IA ao subir (`setupProviders` em `src/llm/routing.ts`): chaves diretas `ANTHROPIC_API_KEY` (Claude), `OPENAI_API_KEY` (GPT, GPT Image) e `GEMINI_API_KEY` (Gemini, Nano Banana), e/ou `OPENROUTER_API_KEY` (tudo). Cada modelo vai primeiro pela chave direta do fornecedor (prefixo do `providerModel`) e, se falhar **antes do primeiro pedaço de texto**, pelo OpenRouter; depois de começar a responder nunca troca. Modelos sem chave que os atenda saem do catálogo e os níveis do Dohko One caem para outro disponível (`resolveTierDefaults`). Sem nenhuma chave, o app roda em **modo simulado** (`MockProvider`): respostas e apps de exemplo, sem custo. Os testes usam o mock.

## Arquitetura

```
src/
  app.ts               Fastify: rotas internas (x-api-key), /p/:slug público, front estático (SPA)
  server.ts            bootstrap: env, migrations, catálogo, provedor, jobs
  routes/user.ts       /api com sessão: conta, conversas, chat em streaming (SSE), construtor, anexos, publicação, painel, cobrança
  routes/experts.ts    especialistas e base de conhecimento
  routes/skills.ts     habilidades (skills): prontas (BUILTIN_SKILLS, IDs "dohko:…") e da empresa (tabela skills); a pessoa liga até 5 por
                       conversa (conversations.skill_ids, PUT /api/conversations/:id/skills) e as instruções entram no fim do prompt de sistema
  routes/team.ts       convites, membros, limites por pessoa, troca de workspace
  routes/sso.ts        login corporativo OIDC (Google Workspace / Microsoft 365) e configuração por domínio
  routes/integrations.ts  especialistas consultáveis por outros apps da Dohko (/workspaces/:wid/experts…, x-api-key, cobra créditos do workspace)
  routes/appdata.ts    dados dos apps do construtor: público /apps/{test|live}/… (envia; só lê "publico_*") e painel do dono /api/conversations/:id/data
  app-templates/       modelos de negócio prontos do construtor (salão, cardápio com Pix, orçamentos, clientes, estoque, contatos): HTML completo com CONFIG no topo; POST /api/conversations/:id/template aplica num app vazio, sem gastar créditos
  sdk/                 window.dohko injetado nos apps (enviar, listar, pix, qrcode, whatsapp); pix.ts = BR Code do Banco Central
  audit.ts             histórico de auditoria do workspace
  credits/             motor de créditos (pricing, engine, repo em memória e Postgres)
  llm/                 models.ts (catálogo + IDs do OpenRouter; ID direto = sem prefixo, Claude com hífen, ou campo `direct`), router.ts (Dohko One),
                       provider.ts (OpenRouter, Anthropic direto e mock), direct.ts (OpenAI direto pela API Responses e Gemini direto),
                       routing.ts (RoutedProvider: escolhe a chave por modelo e troca de caminho em caso de falha), prompts.ts
                       websearch.ts: busca na web no chat (quando pesquisar, instrução com a data, fontes). Usa a chave que atende o modelo:
                       plugin "web" do OpenRouter (motor em WEB_SEARCH_ENGINE, custo já vem em usage.cost), web_search do Claude ou da
                       OpenAI direto (US$ 0,01 por busca) ou Busca Google do Gemini (US$ 0,014 por consulta); nas diretas o custo entra
                       como toolCostsUSD. Construtor de apps nunca pesquisa.
                       images.ts: geração de imagens no chat ("crie uma imagem de…", botão "Imagem", ajuste "agora deixe o fundo…"
                       usa a imagem anterior como referência). GPT Image pela OpenAI direto, Nano Banana pelo Gemini direto, todos pelo
                       OpenRouter (POST /api/v1/images, base64, custo em usage.cost); pelas diretas o custo é o estUSD do catálogo.
                       Modelos de imagem sem chave saem do menu; só com a Anthropic não gera (o chat diz que não está ativada, sem citar fornecedor, e não cobra). Catálogo em DEFAULT_IMAGE_MODELS ou
                       DOHKO_IMAGE_MODELS. A imagem vira attachment (kind "image") da resposta; action_usage com task_type
                       "image:<modelo>" e tool_cost_usd = custo real. Nunca aceitar SVG de volta (decodeImage só png/jpeg/webp).
  billing/stripe.ts    checkout, recarga, webhooks
  uploads.ts           extração de PDF/DOCX/XLSX/CSV/texto e imagens. PDF escaneado (sem texto) no chat: as páginas (até MAX_PDF_PAGES)
                       viram JPEG em attachments.pages e vão ao modelo como imagens (na base de conhecimento continua PDF_SEM_TEXTO).
                       Foto acima de 5 MB é reduzida para JPEG (@napi-rs/canvas) em vez de recusada.
  config-status.ts     checklist "pronto para vender" (GET /api/admin/status, nunca devolve valores de chaves)
  mail.ts              e-mail transacional (Resend) ou log em desenvolvimento
  jobs.ts              expiração de créditos e reservas órfãs (15 min)
migrations/            SQL numerado, aplicado ao subir (com pg_advisory_lock)
web/                   React + Vite, sem framework de CSS (web/src/styles.css); layout e navegação padrão em web/src/ui (Dohko UI, ver docs/DOHKO-UI.md)
web/src/install/       app instalável (PWA): botão "Instalar app" e passo a passo Windows/Mac/celular; manifest, ícones e sw.js em web/public
                       (o sw.js NÃO guarda /api, /p/ nem /apps/: só mostra offline.html sem internet)
test/                  vitest; fixtures em test/fixtures
```

## Regras que não podem quebrar

- **Créditos**: todo uso de IA segue `estimate → reserve → (modelo roda) → settle | release`. Saldo nunca fica negativo (excesso vira `writeoff`). `credit_ledger` é só de inserção e precisa fechar com a soma dos `credit_buckets`. Concessões e `settle` são idempotentes por chave (`idempotency_keys`). Toda operação do motor roda dentro de `withWorkspaceLock` (SELECT … FOR UPDATE).
- **Falha do modelo sem resposta não cobra nada** (release). Resposta parcial cobra só o que foi gerado.
- **Migrations**: nunca edite uma migration existente; crie a próxima numerada (`005_...sql`).
- **Sessão**: o preHandler de `/api` confere a associação ao workspace em todo pedido (membro removido perde acesso na hora) e recusa sessões emitidas antes da última troca de senha (`iat` × `password_changed_at`). Não remova isso.
- **Senha provisória** (Equipe → cadastrar participantes): `generateTempPassword` (12 caracteres sem ambíguos, ~68 bits). A senha só aparece na resposta (`cache-control: no-store`); no banco só o hash, nunca na auditoria. Conta nasce com `must_change_password`: o preHandler só libera `GET /api/me`, `/api/account/password` e logout (403 `TROQUE_A_SENHA`). Vale 7 dias (`SENHA_PROVISORIA_EXPIRADA`). Quem já tem conta só é adicionado à equipe: **nunca** se troca a senha de conta existente, e o dono só gera nova provisória para quem ainda não criou a própria (`PESSOA_JA_CRIOU_A_SENHA`). Máximo 50 por vez e 200 por equipe a cada 24h. Sessões guardam `iatMs` e `password_changed_at` usa o relógio da API.
- **Colaboradores** (Painel → Colaboradores, `src/routes/collaborators.ts`): só o **superadmin** (`ADMIN_EMAILS`, definido no servidor) cria acessos, troca papel e desativa/reativa (403 `SOMENTE_SUPERADMIN`). Papel em `users.platform_role`: `admin` também vê o painel; `collaborator` só usa a Dohko. A conta entra como membro do workspace em que o superadmin está, com as mesmas regras da senha provisória (conta existente nunca tem a senha trocada). `users.disabled_at` bloqueia login, SSO, redefinição e derruba sessões abertas (`ACESSO_DESATIVADO`, só depois da senha certa no login). Superadmin nunca é alterado pelo painel (`NAO_PODE_ALTERAR_SUPERADMIN`).
- **Recuperação de senha**: `/api/auth/forgot` responde igual exista ou não a conta (não revela e-mails). No banco fica só o sha256 do token; uso único, 1 hora, no máximo 3 pedidos por hora por conta.
- **Business** (`isBusinessPlan`): privacidade reforçada (OpenRouter com `provider: { data_collection: "deny", zdr: true }`), limite mensal de créditos por pessoa (402 `LIMITE_DO_MEMBRO`), auditoria (`GET /api/audit`, só dono) e login corporativo. Recursos Business fora do plano respondem 403 `RECURSO_DO_BUSINESS`. A auditoria grava sempre (todos os planos); só a visualização é do Business.
- **Login corporativo**: só aceita e-mail comprovado pelo provedor (Google `email_verified` + `hd`; Microsoft UPN de conta corporativa, conta pessoal recusada). Um workspace só reivindica o domínio que o **dono comprovou entrando pelo login corporativo**; domínios pessoais (gmail, outlook…) nunca. Com "obrigatório", e-mails do domínio não entram nem se cadastram com senha e não recebem link de redefinição. Estado e PKCE em cookie assinado de 10 minutos.
- **Apps publicados** (`/p/:slug`) são servidos com `Content-Security-Policy: sandbox` sem `allow-same-origin`. Nunca adicione `allow-same-origin` (o app publicado passaria a poder usar a sessão de quem está logado).
- **Modelos prontos** (`src/app-templates/`): o JavaScript fica dentro de `String.raw`, então nada de crases nem `${`. Lista pública (`publico_*`) nunca recebe nome, telefone, e-mail, CPF ou endereço (o teste confere). Aplicar modelo só em app com `artifact_version = 0` (409 `APP_JA_TEM_VERSAO`).
- **Correção automática** (`POST /api/conversations/:id/autofix`): a prévia injeta um vigia de erros (`ERROR_WATCH` em `web/src/components/Preview.tsx`, só na prévia, nunca em `/p/`) que avisa por `postMessage`; a Dohko conserta sem cobrar créditos. Uma tentativa por versão (`autofix_attempted_version`), nunca em cima de versão que veio de correção (`autofix_made_version`, evita laço) e no máximo `AUTOFIX_DAILY_LIMIT` por workspace em 24 h. O custo real vai para `action_usage` com `credits = 0` e `task_type = "autofix:<modelo>"` (aparece no painel de margem). O texto do erro vem do navegador: o prompt manda tratar como dado.
- **Dados dos apps**: qualquer visitante pode ENVIAR registros; ler só coleções `publico_*` (o prompt proíbe dados pessoais nelas). Dono vê tudo no painel. Rotas públicas ficam fora do escopo `/api`, sem cookies, com CORS `*`; prévia usa chave HMAC por conversa e dados `test` separados dos `live`. Limites em `APP_DATA_LIMITS`.
- **Isolamento**: toda consulta filtra por `workspace_id` da sessão; conversas também por `user_id`.
- **Erros da API**: códigos em MAIÚSCULAS_COM_UNDERLINE em português (`SALDO_INSUFICIENTE`, `SOMENTE_DONO`), via `Object.assign(new Error(code), { statusCode })`. O front traduz para frases.
- **Marca única "Dohko IA Online"** (decisão do dono, 05/12/2026): o cliente nunca vê nome de outra IA ou fornecedor (Claude, GPT, Gemini, Nano Banana, FLUX, OpenRouter, Anthropic, OpenAI…). `ModelCatalog` e `ImageCatalog` passam os modelos por `src/llm/branding.ts` (nomes Dohko em `label`/`vendor`/`description`; nome real só em `providerLabel`, nunca vai no `list()`). Famílias (decisão do dono, 06/12/2026) em `AI_FAMILIES`: tudo que roda na Anthropic é **Dohko Ágil** (chat, construtor, dados de vendas, somas), tudo que roda no Gemini é **Dohko Genie** (fotos e vídeos); a família sai do prefixo do `providerModel`. Para nomear outra IA, acrescente uma família. Modelo novo: adicione o nome em `PUBLIC_MODEL_NAMES`/`PUBLIC_IMAGE_MODEL_NAMES` (sem isso ganha o nome da família, ou um genérico). Os prompts (`IDENTITY` em `prompts.ts`) mandam a IA se apresentar como Dohko IA Online. Textos do front, mensagens do chat e erros também não citam fornecedores (`test/branding.test.ts`). Só o painel de margem (administradores da Dohko) mostra os IDs internos.
- **Hospedagem, download e GitHub** (decisões do dono, 09/12/2026: manter a pessoa usando dentro da Dohko e cobrar por sair dela):
  - **Hospedagem paga por app**: `CONFIG.hostingMonthlyBRL` (env `HOSTING_PRICE_BRL`, padrão R$ 59,00/mês; 0 = grátis). Assinatura mensal do Stripe **por app**, separada da assinatura do plano (`createHostingCheckout`, metadata `kind: "hosting"`, uma por app: `HOSPEDAGEM_JA_CONTRATADA`). O `invoice.paid` estende `conversations.hosting_paid_until` e publica o app; cancelar (`DELETE /api/conversations/:id/hosting`) é no fim do período. Sem hospedagem ativa (`hostingActive` em `src/hosting.ts`, com `hostingGraceDays` de tolerância): publicar responde 402 `HOSPEDAGEM_NECESSARIA`, `/p/:slug` mostra "App fora do ar" (402) e `/apps/live/…` responde 404. A tela "Apps no ar" (`/meus-apps`, `GET /api/apps`) mostra o estado de cada um.
  - **Download** (`POST /api/conversations/:id/download`) e **envio ao GitHub** (`POST /api/conversations/:id/github`): créditos por versão (`DOWNLOAD_CREDITS` e `GITHUB_CREDITS`, padrão 5), só de créditos pagos (nunca os grátis do dia), idempotentes por `dl_<conversa>_v<versão>` e `gh_<conversa>_v<versão>`. O GitHub reserva antes (`reserve` com `paidOnly`), envia e só então cobra (`settleFixed`); recusa do GitHub devolve a reserva. A versão paga fica em `app_downloads`/`app_github_exports` e libera repetir sem cobrar (o download libera também a aba Código). O token do GitHub é usado só no pedido: **nunca** é salvo, registrado em log ou na auditoria. Contam no limite mensal do Business e vão para `action_usage` com `task_type` `download`/`github`.
- **Habilidades**: as instruções entram depois das regras da Dohko e o prompt diz que identidade, segurança e formato prevalecem. Habilidade de outro tipo (chat × construtor) ou de outro workspace é recusada (400 `HABILIDADE_INVALIDA`); as prontas não editam (403).
- **Validação**: toda entrada com zod.
- Não coloque segredos no código nem no git (`.env` é ignorado).

## Onde ajustar negócio

- Margem, créditos diários, validades: `CONFIG` em `src/credits/config.ts`
- **Preços** (decisão do dono, 09/12/2026, substitui a regra "15% abaixo da Lovable"): **quatro planos de preço fixo** em `PLAN_TABLE` (`src/credits/plans.ts`): Basic R$ 49 (50 créditos), Pro R$ 99 (110), Business R$ 199 (240), Enterprise R$ 249 (320). **O R$/crédito cai a cada plano.** Anual = 10× o mensal (créditos liberados todo mês). Recarga = R$/crédito do plano + ~15%. Valor do crédito (base custo → créditos) = R$/crédito do Basic; margem sobre a IA nunca abaixo de 55% (`test/pricing.test.ts`). Business e Enterprise têm os recursos Business (`BUSINESS_TIERS`). Os degraus antigos (`pro_100`… `business_10000`) ficam ocultos com `legacy: true`: quem já está neles continua, mas checkout e troca só aceitam os planos novos.
- Plano anual: cobrado uma vez por ano; os créditos são liberados todo mês por `jobs.ts` (`next_plan_grant_at`), idempotente por mês.
- Stripe: preços montados na hora (`price_data`), sem cadastro no painel; troca de plano por `subscriptions.update` com proporcional (a fatura da troca, `billing_reason = subscription_update`, dá só a diferença de créditos entre o plano novo e o anterior; rebaixar não dá nada; `grantPlanChange`); nunca abrir segunda assinatura para o mesmo workspace.
- Modelos e IDs do OpenRouter: `src/llm/models.ts` ou `DOHKO_MODELS` no `.env`
- Regras do Dohko One: `src/llm/router.ts`
- Personalidade e regras do construtor: `src/llm/prompts.ts`

## Pendências conhecidas (decisões do dono do produto)

Histórico completo e próximos passos combinados: `docs/HANDOFF.md`.

1. **Chaves de IA** (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` e/ou `OPENROUTER_API_KEY`): sem nenhuma o app fica em modo simulado. No Mac ainda estão vazias.
2. **Publicar online** em shioncorp.com.br numa VPS existente (subdomínio e VPS a confirmar). A VPS `dohko` roda VoIP: conferir portas 80/443 antes; nunca mexer no firewall dela.
3. Stripe (chaves e webhook), Resend, login corporativo: pelo `scripts/configurar.sh`.
4. Produto, nesta ordem: ~~modelos de negócio brasileiros no construtor~~ (feito) → ~~correção automática grátis de erros da prévia~~ (feito) → ~~busca na web no chat~~ (feita) → ~~geração de imagens no chat~~ (feita) → ~~PDF escaneado no chat~~ (feito, lido pelo modelo de visão) → WhatsApp como canal.

# Passagem para o Claude Code — Dohko IA (04/12/2026)

Resumo de tudo o que foi feito até aqui e do que falta, para continuar o trabalho pelo Claude Code no Mac.
As regras do projeto estão no `CLAUDE.md`, que o Claude Code lê sozinho: este arquivo é o histórico e a lista de próximos passos.

**Estado:** `main` em `cd94405` (GitHub = Mac, sem nada pendente). 130 testes passando, typecheck da API e da interface limpo.
Repositório: `github.com/douglasbarretooficial01/dohko-ia` (ainda **público**: deixar privado).

---

## 1. O produto

IA de trabalho para PMEs brasileiras, concorrendo com a **Lovable** (constrói apps) e a **Adapta One** (hub de IA).
O benchmark completo está no projeto "Dohko IA - Benckmark" do Claude (`claude/benchmark-lovable-adapta-one.md`).

Posicionamento decidido em 28/11: **"a Lovable faz o app; a Dohko faz o app que já funciona no negócio brasileiro no primeiro dia"**
(dados de verdade, Pix, WhatsApp, modelos de negócio brasileiros, correção de erros sem cobrar).

## 2. O que já está pronto

| Área | O que existe |
| :- | :- |
| **Chat** | Vários modelos com o roteador **Dohko One** (escolhe o modelo pela pergunta), streaming, anexos (PDF, DOCX, XLSX, CSV, imagens) |
| **Construtor de apps** | Prévia, versões, publicação em `/p/:slug` (isolada, sem `allow-same-origin`) |
| **Dados dos apps** | `window.dohko.enviar/listar`: formulários, pedidos e agendamentos salvos; aba **Dados** (teste × publicado, apagar, CSV para Excel). Visitante só envia; ler, só listas `publico_*` |
| **Pix e WhatsApp** | `dohko.pix()` gera o BR Code (conferido com o exemplo do Banco Central), `dohko.qrcode()`, `dohko.whatsapp()` |
| **Especialistas** | Assistentes com instruções e base de conhecimento (arquivos até 25 MB); consultáveis por outros apps da Dohko via `x-api-key` (`src/routes/integrations.ts`) |
| **Equipes** | Convite por link, **cadastro com senha provisória** (lista "Nome, e-mail", mensagem pronta para WhatsApp, troca obrigatória no 1º acesso), troca de workspace, limite de créditos por pessoa |
| **Contas** | Cadastro, login, esqueci minha senha (e-mail pelo Resend ou link no log), trocar senha logado, sessões derrubadas na troca |
| **Créditos e preços** | Motor `estimate → reserve → settle/release`, créditos em reais. Quatro planos (09/12/2026): **Basic R$ 49 / 50 créditos, Pro R$ 99 / 110, Business R$ 199 / 240, Enterprise R$ 249 / 320**, crédito mais barato a cada plano; anual = 10 meses; recarga por plano. Degraus antigos ocultos (legacy) |
| **Cobrança** | Stripe com preços montados na hora, troca de plano, portal, recarga, webhooks (testado com Stripe falso) |
| **Business** | Privacidade reforçada no OpenRouter (ZDR), auditoria, limite por pessoa, login corporativo Google/Microsoft |
| **IA** | OpenRouter (Claude, GPT, Gemini) **ou** chave da Anthropic direto (só Claude Haiku e Sonnet) **ou** modo simulado |
| **Operação** | `scripts/configurar.sh` (pergunta, testa e grava as chaves), `scripts/instalar-vps.sh` (HTTPS com Caddy, backup diário), painel de admin com **Status da configuração** |
| **Marca** | Logo e cores da Dohko Technology (laranja, fundo creme) |

## 3. O que falta para funcionar de verdade (com o dono)

1. **Chave de IA.** Sem ela, o app fica em **modo simulado** e não responde de verdade: foi a maior fonte de confusão até agora.
   No Mac, o `.env` está com `OPENROUTER_API_KEY` e `ANTHROPIC_API_KEY` **vazias**. Caminho mais simples: criar a chave `sk-ant-…`
   em console.anthropic.com (Billing → API Keys) e rodar `sh scripts/configurar.sh` (passo 1/6).
   A assinatura Claude Pro/Max **não** serve: precisa ser chave de API.
2. **Administrador.** `ADMIN_EMAILS` está vazio no Mac; deve ser `douglas.barreto@dohkotechnology.com.br` (configurador, passo 6/6).
3. **Colocar online.** O dono quer o endereço em **shioncorp.com.br**, numa **VPS que já existe** (decisão de 03/12; o subdomínio
   exato e qual VPS ainda não foram confirmados: sugestão `ia.shioncorp.com.br`).
   - Atenção: a VPS `dohko` (acessada com `ssh dohko`) roda **VoIP (rtpengine)** e tem regras de iptables próprias. Antes de instalar
     qualquer coisa, conferir só olhando se as portas 80/443 estão livres. O `instalar-vps.sh` para sozinho se estiverem ocupadas.
     Se já houver um servidor web, colocar a Dohko atrás dele (proxy para `127.0.0.1:${API_PORT}`).
   - Enquanto não estiver online, convites não funcionam: o link aponta para `localhost`, que só existe no Mac.
4. **Stripe** (chaves de teste e depois `sk_live_`, webhook `https://<domínio>/webhooks/stripe`), **Resend** (e-mail) e, se quiser,
   credenciais do login corporativo. Tudo pelo configurador.
5. **Deixar o repositório privado** no GitHub (depois disso, o `curl` do README para baixar o instalador deixa de funcionar).

## 4. Próximos passos do produto (combinados, não começados)

Na ordem do plano "melhor que a Lovable":

1. ~~**Modelos de negócio brasileiros** prontos no construtor~~ (feito em 04/12, `src/app-templates/`): salão com agendamento,
   cardápio com pedido e Pix, orçamentos, cadastro de clientes, controle de estoque, captação de contatos. O app nasce na
   versão 1 sem gastar créditos e é editado pelo chat.
2. ~~**Correção automática grátis**~~ (feito em 05/12, `POST /api/conversations/:id/autofix`): a prévia avisa quando o app quebra (erro de JavaScript via `postMessage`) e a Dohko conserta
   sozinha, sem cobrar crédito (limitar a 1 tentativa por versão; custo vai para a margem).
3. **Busca na web no chat**: o Dohko One percebe perguntas que dependem de informação atual (placar, preço, notícia) e pesquisa
   antes de responder, com fontes e custo nos créditos. Pedido do dono depois da pergunta sobre o Corinthians.
   **Feito (05/12):** botão "Web" no chat (automático, sempre, desligada), fontes abaixo da resposta e custo da busca nos créditos e na
   margem. Usa a mesma chave de IA (OpenRouter ou Anthropic), sem chave nova; no modo simulado mostra fontes de exemplo.
4. **Geração de imagens no chat** (feito em 05/12, `src/llm/images.ts`): a Dohko percebe "crie uma imagem de…" (ou o botão
   "Imagem" fica em "sempre"), escolhe o modelo (automático = GPT Image 2; há Nano Banana 2, FLUX.2 Pro, Seedream 5.5, Recraft Flash
   e Nano Banana Pro) e o formato (1:1, 16:9, 9:16, 4:3, 3:4). "Agora deixe o fundo branco" ajusta a imagem anterior. Usa a mesma
   chave do OpenRouter; o custo real entra nos créditos e no painel de margem ("Imagem"). Sem OpenRouter, o chat explica e não cobra.
5. Depois: WhatsApp como canal, OCR de PDF escaneado.

## 5. Coisas soltas que é bom saber

- **Ramo `feat/maritaca-sabia`** (só no Mac): integração com a Maritaca (Sabiá) começada e guardada; não foi para o `main`.
  Há também um `stash` "marca aplicada a mão antes do pull" (igual ao `main`; pode ser descartado).
- **Limpeza da pasta pessoal do Mac:** um script antigo copiou `src/`, `web/`, `test/`, `scripts/`, `migrations/`, `node_modules/`
  para `~` (a pasta pessoal). Mover para `~/dohko-ia-limpeza` (não apagar) quando o dono quiser.
- **OrbStack** precisa estar aberto para o Docker funcionar no Mac (sugestão: "Iniciar ao entrar").
- **Duas sessões de IA mexeram no mesmo repositório** (esta, na nuvem, e o Claude Code no Mac). Daqui para frente, trabalhar só pelo
  Claude Code e sempre fazer `git pull` antes de começar.
- O dono prefere seguir sem muitas perguntas ("siga", "vamos em frente"), mas se confunde com o Terminal: comandos prontos para copiar,
  um passo de cada vez, sem textos de exemplo que pareçam comando (ele já colou `IP_DA_VPS` e `ia.seudominio.com.br` literalmente).

## 6. Histórico (resumo)

| Quando | O quê |
| :- | :- |
| 27–28/11 | Benchmark; lógica de créditos da Lovable trazida para a Dohko; motor de créditos; app completo (chat + construtor); Docker no Mac |
| 28/11 | Publicação, anexos, painel, especialistas, equipes, Excel; troca de senha por e-mail; catálogo de modelos atualizado |
| 28/11 | Preços 15% abaixo da Lovable; plano Business com as 4 funções; configurador de chaves; instalador da VPS; status da configuração |
| 28/11 | Apps com dados de verdade, Pix e WhatsApp; Claude direto (chave da Anthropic) |
| 29–30/11 (Mac) | Marca Dohko, portas configuráveis, esqueci senha no cadastro, especialistas para outros apps, base de conhecimento 25 MB |
| 01/12 | Cadastro de participantes com senha provisória |
| 03/12 | Diagnóstico: convite não funciona porque o app só existe em `localhost`; decisão de publicar em shioncorp.com.br |

#!/bin/sh
# Configurador da Dohko IA: pergunta cada chave, testa na fonte e grava no .env.
# Uso (de dentro da pasta do projeto, no Mac ou na VPS):  sh scripts/configurar.sh
# Enter mantém o valor atual. As chaves não aparecem na tela nem ficam no histórico do terminal.
set -e

is_dohko() { [ -f "$1/docker-compose.yml" ] && [ -f "$1/package.json" ] && grep -q '"name": "dohko-ia"' "$1/package.json" 2>/dev/null; }
if is_dohko "$PWD"; then cd "$PWD"
elif is_dohko "$HOME/dohko-ia"; then cd "$HOME/dohko-ia"
elif is_dohko "/opt/dohko-ia"; then cd "/opt/dohko-ia"
else echo "Rode de dentro da pasta da Dohko IA (ex.: cd ~/dohko-ia)."; exit 1
fi

if [ ! -f .env ]; then
  cp .env.example .env
  echo "Criei o .env a partir do exemplo."
fi

# ---------- utilitários ----------
get_env() { grep -E "^$1=" .env | tail -1 | cut -d= -f2-; }
set_env() { # grava KEY=VALOR de forma segura (sem sed: o valor pode ter qualquer caractere)
  K="$1" V="$2" awk 'BEGIN { k = ENVIRON["K"]; v = ENVIRON["V"]; done = 0 }
    index($0, k "=") == 1 { if (!done) { print k "=" v; done = 1 } ; next }
    { print }
    END { if (!done) print k "=" v }' .env > .env.tmp && mv .env.tmp .env
  chmod 600 .env
}
ask_secret() { # $1 = pergunta; resposta em REPLY, sem eco
  printf "%s" "$1"
  stty -echo 2>/dev/null || true
  read -r REPLY || REPLY=""
  stty echo 2>/dev/null || true
  echo ""
  clean_reply
}
ask() { printf "%s" "$1"; read -r REPLY || REPLY=""; clean_reply; }
# tira espaços, quebras de linha do Windows e os marcadores de "colar" de alguns terminais
clean_reply() { REPLY=$(printf "%s" "$REPLY" | tr -d ' \t\r\033' | sed 's/\[20[01]~//g'); }
# mostra só o começo e o tamanho (nunca a chave inteira), para ajudar a achar o erro
peek() { printf "%s… (%s caracteres)" "$(printf "%s" "$1" | cut -c1-8)" "${#1}"; }
status_of() { v=$(get_env "$1"); if [ -n "$v" ]; then echo "configurada"; else echo "vazia"; fi; }
http_code() { curl -s -o /dev/null -w "%{http_code}" -m 15 "$@" || echo "000"; }

changed=0
for k in API_KEY SESSION_SECRET; do
  v=$(get_env "$k")
  case "$v" in ""|troque*) set_env "$k" "$(openssl rand -hex 32)"; echo "✓ $k gerada."; changed=1 ;; esac
done

echo ""
echo "== 1/6 IA de verdade (Claude: $(status_of ANTHROPIC_API_KEY) · OpenAI: $(status_of OPENAI_API_KEY) · Gemini: $(status_of GEMINI_API_KEY) · OpenRouter: $(status_of OPENROUTER_API_KEY)) =="
echo "   Sem nenhuma chave, a Dohko fica em modo simulado. Cada modelo usa a chave do próprio fornecedor e, se ela falhar,"
echo "   o OpenRouter (se houver). Para não depender do OpenRouter, cole as três primeiras:"
echo "   Claude (Anthropic): https://console.anthropic.com → Billing (coloque créditos) → API Keys. Começa com sk-ant-"
echo "   GPT e GPT Image (OpenAI): https://platform.openai.com/api-keys (coloque créditos em Billing). Começa com sk-"
echo "   Gemini e Nano Banana (Google): https://aistudio.google.com/apikey (ative o faturamento). Começa com AIza"
echo "   OpenRouter (todos numa conta só, e FLUX/Seedream/Recraft): https://openrouter.ai/keys. Começa com sk-or-"
while :; do
  ask_secret "   Cole uma chave (Enter para seguir): "
  case "$REPLY" in
    "") break ;;
    sk-ant-*)
      code=$(http_code -H "x-api-key: $REPLY" -H "anthropic-version: 2023-06-01" https://api.anthropic.com/v1/models)
      if [ "$code" = "200" ]; then set_env ANTHROPIC_API_KEY "$REPLY"; echo "   ✓ Chave do Claude válida e gravada."; changed=1
      else echo "   ✗ A Anthropic recusou a chave (HTTP $code). Nada foi gravado. Recebi $(peek "$REPLY")."
        echo "     Confira se copiou a chave inteira e se há créditos em console.anthropic.com → Billing."; fi ;;
    sk-or-*)
      code=$(http_code -H "Authorization: Bearer $REPLY" https://openrouter.ai/api/v1/key)
      if [ "$code" = "200" ]; then set_env OPENROUTER_API_KEY "$REPLY"; echo "   ✓ Chave do OpenRouter válida e gravada."; changed=1
      else echo "   ✗ O OpenRouter recusou a chave (HTTP $code). Nada foi gravado. Recebi $(peek "$REPLY")."; fi ;;
    sk-*)
      code=$(http_code -H "Authorization: Bearer $REPLY" https://api.openai.com/v1/models)
      if [ "$code" = "200" ]; then set_env OPENAI_API_KEY "$REPLY"; echo "   ✓ Chave da OpenAI válida e gravada."; changed=1
      else echo "   ✗ A OpenAI recusou a chave (HTTP $code). Nada foi gravado. Recebi $(peek "$REPLY")."; fi ;;
    AIza*)
      code=$(http_code -H "x-goog-api-key: $REPLY" https://generativelanguage.googleapis.com/v1beta/models)
      if [ "$code" = "200" ]; then set_env GEMINI_API_KEY "$REPLY"; echo "   ✓ Chave do Gemini válida e gravada."; changed=1
      else echo "   ✗ O Google recusou a chave (HTTP $code). Nada foi gravado. Recebi $(peek "$REPLY")."; fi ;;
    *) echo "   ✗ Recebi $(peek "$REPLY"), que não parece chave da Anthropic (sk-ant-), OpenAI (sk-), Gemini (AIza) nem OpenRouter (sk-or-). Nada foi gravado." ;;
  esac
done

echo ""
echo "== 2/6 Pagamentos: Stripe (chave atual: $(status_of STRIPE_SECRET_KEY)) =="
echo "   Em https://dashboard.stripe.com/apikeys. Para testar, use a chave de teste (sk_test_...)."
echo "   Clique em \"Revelar chave de teste\" antes de copiar (a versão mascarada sk_test_…abcd não funciona)."
ask_secret "   Cole a chave secreta sk_... (Enter mantém): "
case "$REPLY" in
  pk_*) echo "   ✗ Essa é a chave PUBLICÁVEL (pk_). Use a chave SECRETA, que começa com sk_test_ ou sk_live_."; REPLY="" ;;
  ""|sk_*|rk_*) ;;
  *) echo "   ✗ Recebi $(peek "$REPLY"), que não parece uma chave do Stripe (começa com sk_test_ ou sk_live_)."; REPLY="" ;;
esac
if [ -n "$REPLY" ]; then
  code=$(http_code -u "$REPLY:" https://api.stripe.com/v1/balance)
  if [ "$code" = "200" ]; then
    set_env STRIPE_SECRET_KEY "$REPLY"; changed=1
    case "$REPLY" in sk_live_*) echo "   ✓ Chave de PRODUÇÃO válida e gravada (cobranças reais).";; *) echo "   ✓ Chave de teste válida e gravada.";; esac
  else
    echo "   ✗ O Stripe recusou a chave (HTTP $code). Nada foi gravado."
    echo "     Recebi $(peek "$REPLY"). Uma chave secreta completa tem uns 100 caracteres;"
    echo "     se veio bem menos, ela foi copiada mascarada ou pela metade. Rode o configurador de novo."
  fi
fi

echo ""
echo "== 3/6 Confirmação de pagamento: segredo do webhook (atual: $(status_of STRIPE_WEBHOOK_SECRET)) =="
echo "   No Mac: rode 'stripe listen --forward-to localhost:3000/webhooks/stripe' e copie o whsec_."
echo "   Na VPS: crie o endpoint {seu domínio}/webhooks/stripe no painel do Stripe e copie o segredo."
ask_secret "   Cole o whsec_... (Enter mantém): "
if [ -n "$REPLY" ]; then
  case "$REPLY" in whsec_*) set_env STRIPE_WEBHOOK_SECRET "$REPLY"; echo "   ✓ Gravado."; changed=1 ;; *) echo "   ✗ Não parece um segredo de webhook (começa com whsec_). Nada foi gravado." ;; esac
fi

echo ""
echo "== 4/6 E-mail de recuperação de senha: Resend (atual: $(status_of RESEND_API_KEY)) — opcional =="
echo "   Em https://resend.com/api-keys. O domínio do remetente precisa estar verificado no Resend."
ask_secret "   Cole a chave re_... (Enter pula): "
if [ -n "$REPLY" ]; then
  case "$REPLY" in
    re_*)
      code=$(http_code -H "Authorization: Bearer $REPLY" https://api.resend.com/domains)
      if [ "$code" = "200" ] || [ "$code" = "401" ]; then
        # 401 aqui = chave restrita a envio (não lista domínios), que também serve
        set_env RESEND_API_KEY "$REPLY"; changed=1; echo "   ✓ Gravada."
        ask "   Remetente (Enter mantém \"$(get_env MAIL_FROM)\"): "
        [ -n "$REPLY" ] && set_env MAIL_FROM "$REPLY"
      else echo "   ✗ O Resend recusou a chave (HTTP $code). Nada foi gravado."; fi ;;
    *) echo "   ✗ Não parece uma chave do Resend (começa com re_). Nada foi gravado." ;;
  esac
fi

echo ""
echo "== 5/6 Login corporativo (Business) — opcional =="
valid_google() { case "$1" in *.apps.googleusercontent.com) return 0;; *) return 1;; esac; }
valid_ms() { printf "%s" "$1" | grep -Eqi '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'; }
g=$(get_env GOOGLE_CLIENT_ID); if [ -n "$g" ] && ! valid_google "$g"; then set_env GOOGLE_CLIENT_ID ""; set_env GOOGLE_CLIENT_SECRET ""; changed=1; echo "   (Apaguei um ID do Google inválido que estava gravado.)"; fi
m=$(get_env MICROSOFT_CLIENT_ID); if [ -n "$m" ] && ! valid_ms "$m"; then set_env MICROSOFT_CLIENT_ID ""; set_env MICROSOFT_CLIENT_SECRET ""; changed=1; echo "   (Apaguei um ID da Microsoft inválido que estava gravado.)"; fi
echo "   Google: $(status_of GOOGLE_CLIENT_ID) · Microsoft: $(status_of MICROSOFT_CLIENT_ID). Passo a passo no README."
ask "   Configurar agora? (s/N): "
case "$REPLY" in s|S|sim|SIM)
  echo "   Só faça isto se já criou as credenciais no Google Cloud / Azure (README, seção Login corporativo)."
  ask "   Google: ID do cliente (termina em .apps.googleusercontent.com; Enter pula): "
  if [ -n "$REPLY" ]; then
    if valid_google "$REPLY"; then
      gid="$REPLY"; ask_secret "   Google: segredo do cliente: "
      if [ -n "$REPLY" ]; then set_env GOOGLE_CLIENT_ID "$gid"; set_env GOOGLE_CLIENT_SECRET "$REPLY"; changed=1; echo "   ✓ Google gravado."
      else echo "   ✗ Sem o segredo, nada foi gravado."; fi
    else echo "   ✗ Isso não é um ID do Google (termina em .apps.googleusercontent.com). Nada foi gravado."; fi
  fi
  ask "   Microsoft: ID do aplicativo (formato 1234abcd-…; Enter pula): "
  if [ -n "$REPLY" ]; then
    if valid_ms "$REPLY"; then
      mid="$REPLY"; ask_secret "   Microsoft: segredo do cliente: "
      if [ -n "$REPLY" ]; then set_env MICROSOFT_CLIENT_ID "$mid"; set_env MICROSOFT_CLIENT_SECRET "$REPLY"; changed=1; echo "   ✓ Microsoft gravado."
      else echo "   ✗ Sem o segredo, nada foi gravado."; fi
    else echo "   ✗ Isso não é um ID de aplicativo da Microsoft (formato 1234abcd-12ab-…). Nada foi gravado."; fi
  fi
  ;;
esac

echo ""
valid_emails() { printf "%s" "$1" | tr ',' '\n' | grep -Evq '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' && return 1; [ -n "$1" ]; }
a=$(get_env ADMIN_EMAILS)
if [ -n "$a" ] && ! valid_emails "$a"; then set_env ADMIN_EMAILS ""; changed=1; echo "   (Apaguei um valor inválido que estava em administradores.)"; fi
echo "== 6/6 Administradores do painel (atual: \"$(get_env ADMIN_EMAILS)\") =="
ask "   Seu e-mail de login (vários: separe por vírgula; Enter mantém): "
if [ -n "$REPLY" ]; then
  if valid_emails "$REPLY"; then set_env ADMIN_EMAILS "$REPLY"; changed=1; echo "   ✓ Gravado."
  else echo "   ✗ Isso não parece e-mail (ex.: voce@dohko.com.br). Nada foi gravado."; fi
fi

echo ""
if [ "$changed" = "1" ]; then
  if ! docker info >/dev/null 2>&1; then
    echo "As chaves foram gravadas no .env, mas o Docker não está rodando."
    echo "No Mac, abra o OrbStack (open -a OrbStack) e rode: docker compose up -d --force-recreate api"
    exit 0
  fi
  echo "Aplicando (reiniciando a API)..."
  # Reaproveita o projeto do Compose que já roda a API desta pasta (na VPS é "dohkoia", não o
  # nome da pasta). Sem isso o Compose cria um projeto paralelo, com banco novo e vazio.
  running=$(docker ps -a --filter label=com.docker.compose.service=api \
    --filter "label=com.docker.compose.project.working_dir=$PWD" \
    --format '{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.project.config_files"}}' | head -1)
  project="${COMPOSE_PROJECT_NAME:-${running%%|*}}"
  files="${running#*|}"
  set --
  [ -n "$project" ] && set -- -p "$project"
  if [ -n "$running" ] && [ -n "$files" ]; then
    old_ifs=$IFS; IFS=,
    for f in $files; do set -- "$@" -f "$f"; done
    IFS=$old_ifs
  elif [ -f docker-compose.prod.yml ] && [ "$(get_env NODE_ENV)" = "production" ]; then
    set -- "$@" -f docker-compose.yml -f docker-compose.prod.yml
  fi
  # Com a API já rodando, recria só ela (--no-deps: não sobe outro banco).
  [ -n "$running" ] && set -- "$@" up -d --no-deps --force-recreate api || set -- "$@" up -d --force-recreate api
  [ -n "$project" ] && echo "   Projeto do Docker: $project"
  docker compose "$@"
  echo "Pronto. Abra o app e veja 📊 Painel → Status da configuração."
else
  echo "Nada mudou."
fi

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
}
ask() { printf "%s" "$1"; read -r REPLY || REPLY=""; }
status_of() { v=$(get_env "$1"); if [ -n "$v" ]; then echo "configurada"; else echo "vazia"; fi; }
http_code() { curl -s -o /dev/null -w "%{http_code}" -m 15 "$@" || echo "000"; }

changed=0
for k in API_KEY SESSION_SECRET; do
  v=$(get_env "$k")
  case "$v" in ""|troque*) set_env "$k" "$(openssl rand -hex 32)"; echo "✓ $k gerada."; changed=1 ;; esac
done

echo ""
echo "== 1/6 IA de verdade: OpenRouter (chave atual: $(status_of OPENROUTER_API_KEY)) =="
echo "   Crie em https://openrouter.ai/keys (comece com um limite de gasto baixo)."
ask_secret "   Cole a chave sk-or-... (Enter mantém): "
if [ -n "$REPLY" ]; then
  code=$(http_code -H "Authorization: Bearer $REPLY" https://openrouter.ai/api/v1/key)
  if [ "$code" = "200" ]; then set_env OPENROUTER_API_KEY "$REPLY"; echo "   ✓ Chave válida e gravada."; changed=1
  else echo "   ✗ O OpenRouter recusou a chave (HTTP $code). Nada foi gravado."; fi
fi

echo ""
echo "== 2/6 Pagamentos: Stripe (chave atual: $(status_of STRIPE_SECRET_KEY)) =="
echo "   Em https://dashboard.stripe.com/apikeys. Para testar, use a chave de teste (sk_test_...)."
ask_secret "   Cole a chave secreta sk_... (Enter mantém): "
if [ -n "$REPLY" ]; then
  code=$(http_code -u "$REPLY:" https://api.stripe.com/v1/balance)
  if [ "$code" = "200" ]; then
    set_env STRIPE_SECRET_KEY "$REPLY"; changed=1
    case "$REPLY" in sk_live_*) echo "   ✓ Chave de PRODUÇÃO válida e gravada (cobranças reais).";; *) echo "   ✓ Chave de teste válida e gravada.";; esac
  else echo "   ✗ O Stripe recusou a chave (HTTP $code). Nada foi gravado."; fi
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
echo "   Google: $(status_of GOOGLE_CLIENT_ID) · Microsoft: $(status_of MICROSOFT_CLIENT_ID). Passo a passo no README."
ask "   Configurar agora? (s/N): "
case "$REPLY" in s|S|sim|SIM)
  ask "   Google: ID do cliente (Enter pula): "; [ -n "$REPLY" ] && { set_env GOOGLE_CLIENT_ID "$REPLY"; ask_secret "   Google: segredo do cliente: "; set_env GOOGLE_CLIENT_SECRET "$REPLY"; changed=1; }
  ask "   Microsoft: ID do aplicativo (Enter pula): "; [ -n "$REPLY" ] && { set_env MICROSOFT_CLIENT_ID "$REPLY"; ask_secret "   Microsoft: segredo do cliente: "; set_env MICROSOFT_CLIENT_SECRET "$REPLY"; changed=1; }
  ;;
esac

echo ""
echo "== 6/6 Administradores do painel (atual: \"$(get_env ADMIN_EMAILS)\") =="
ask "   E-mails separados por vírgula (Enter mantém): "
if [ -n "$REPLY" ]; then set_env ADMIN_EMAILS "$REPLY"; changed=1; echo "   ✓ Gravado."; fi

echo ""
if [ "$changed" = "1" ]; then
  if ! docker info >/dev/null 2>&1; then
    echo "As chaves foram gravadas no .env, mas o Docker não está rodando."
    echo "No Mac, abra o OrbStack (open -a OrbStack) e rode: docker compose up -d --force-recreate api"
    exit 0
  fi
  echo "Aplicando (reiniciando a API)..."
  if [ -f docker-compose.prod.yml ] && [ "$(get_env NODE_ENV)" = "production" ]; then
    docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --force-recreate api
  else
    docker compose up -d --force-recreate api
  fi
  echo "Pronto. Abra o app e veja 📊 Painel → Status da configuração."
else
  echo "Nada mudou."
fi

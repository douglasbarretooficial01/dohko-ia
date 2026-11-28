#!/bin/sh
# Instala a Dohko IA numa VPS Linux (Ubuntu/Debian) com HTTPS automático.
#
#   curl -fsSL https://raw.githubusercontent.com/douglasbarretooficial01/dohko-ia/main/scripts/instalar-vps.sh -o instalar-vps.sh
#   sudo sh instalar-vps.sh ia.suaempresa.com.br voce@suaempresa.com.br
#
# Antes: aponte o domínio (registro A) para o IP desta VPS.
# O script NÃO mexe em firewall nem em serviços existentes: se as portas 80/443 já estiverem em uso,
# ele para e explica (para não derrubar outro sistema que rode nesta máquina).
set -e

DOMAIN="$1"
ADMIN="$2"
DIR="${DOHKO_DIR:-/opt/dohko-ia}"
REPO="${DOHKO_REPO:-https://github.com/douglasbarretooficial01/dohko-ia.git}"

say() { printf "\n\033[1m%s\033[0m\n" "$*"; }
die() { printf "\n✗ %s\n" "$*" >&2; exit 1; }

if [ "$(uname)" != "Linux" ]; then
  die "Este instalador roda NA VPS, não no Mac. Primeiro entre nela: ssh root@<IP da VPS> (o IP vem no painel do provedor)."
fi
case "$DOMAIN" in *seudominio*|*suaempresa*) die "Troque ia.seudominio.com.br pelo seu domínio de verdade.";; esac
[ "$(id -u)" = "0" ] || die "Rode como root: sudo sh instalar-vps.sh <domínio> <seu-email>"
[ -n "$DOMAIN" ] || die "Informe o domínio. Exemplo: sudo sh instalar-vps.sh ia.suaempresa.com.br voce@suaempresa.com.br"
case "$DOMAIN" in http*|*/*) die "Informe só o domínio, sem http:// nem barras (ex.: ia.suaempresa.com.br).";; esac

say "1/7 Conferindo a máquina"
command -v curl >/dev/null || { apt-get update -qq && apt-get install -y -qq curl; }
command -v git >/dev/null || { apt-get update -qq && apt-get install -y -qq git; }
mem=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
[ "$mem" -ge 1800 ] || echo "  ⚠ Memória: ${mem} MB. Recomendado: 2 GB ou mais (o build pode falhar com menos)."
# porta ocupada = alguém aceita conexão nela (só depende do curl; código 7 = conexão recusada)
port_busy() { rc=0; curl -s -o /dev/null -m 3 "http://127.0.0.1:$1/" || rc=$?; [ "$rc" -ne 7 ]; }
for port in 80 443; do
  if port_busy "$port"; then
    # se quem ocupa é o próprio Caddy da Dohko (reinstalação), tudo bem
    if ! docker ps --format '{{.Names}}' 2>/dev/null | grep -q caddy; then
      die "A porta $port já está em uso por outro programa nesta VPS (veja quem é com: sudo lsof -i :$port).
  Para não derrubar o que já roda aqui, a instalação parou. Use uma VPS só para a Dohko IA,
  ou coloque a Dohko atrás do servidor web existente (proxy para 127.0.0.1:3000)."
    fi
  fi
done
echo "  ✓ Portas 80 e 443 livres."

say "2/7 Conferindo o domínio"
ip_publico=$(curl -fsS -m 10 https://api.ipify.org || echo "")
ip_dominio=$(getent ahostsv4 "$DOMAIN" | awk 'NR==1 {print $1}')
if [ -z "$ip_dominio" ]; then
  die "O domínio $DOMAIN ainda não aponta para nenhum IP. Crie um registro A para ${ip_publico:-o IP desta VPS} e rode de novo (a propagação pode levar alguns minutos)."
elif [ -n "$ip_publico" ] && [ "$ip_dominio" != "$ip_publico" ]; then
  die "O domínio $DOMAIN aponta para $ip_dominio, mas esta VPS é $ip_publico. Corrija o registro A e rode de novo."
fi
echo "  ✓ $DOMAIN → $ip_dominio"

say "3/7 Docker"
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || die "Docker Compose não encontrado depois da instalação."
echo "  ✓ $(docker --version)"

say "4/7 Código"
if [ -d "$DIR/.git" ]; then
  git -C "$DIR" pull --ff-only
else
  git clone "$REPO" "$DIR"
fi
cd "$DIR"
echo "  ✓ $(git log -1 --format='%h %s')"

say "5/7 Configuração de produção (.env)"
if [ -f .env ]; then
  echo "  .env já existe: mantido (só confiro domínio e modo de produção)."
else
  cp .env.example .env
fi
set_env() {
  K="$1" V="$2" awk 'BEGIN { k = ENVIRON["K"]; v = ENVIRON["V"]; d = 0 }
    index($0, k "=") == 1 { if (!d) { print k "=" v; d = 1 }; next } { print }
    END { if (!d) print k "=" v }' .env > .env.tmp && mv .env.tmp .env
}
get_env() { grep -E "^$1=" .env | tail -1 | cut -d= -f2-; }
for k in API_KEY SESSION_SECRET; do
  case "$(get_env $k)" in ""|troque*) set_env "$k" "$(openssl rand -hex 32)";; esac
done
case "$(get_env POSTGRES_PASSWORD)" in ""|dohko) set_env POSTGRES_PASSWORD "$(openssl rand -hex 24)";; esac
set_env NODE_ENV production
set_env APP_URL "https://$DOMAIN"
set_env DOMAIN "$DOMAIN"
[ -n "$ADMIN" ] && set_env ADMIN_EMAILS "$ADMIN"
chmod 600 .env
echo "  ✓ Segredos gerados, APP_URL=https://$DOMAIN"

say "6/7 Subindo (build + banco + HTTPS). Leva de 3 a 6 minutos na primeira vez."
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
i=0
until curl -fsS -m 5 "https://$DOMAIN/health" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -gt 60 ]; then
    echo ""
    docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail 40 api caddy
    die "O site não respondeu em https://$DOMAIN em 5 minutos. Veja o log acima."
  fi
  printf "."
  sleep 5
done
echo ""
echo "  ✓ No ar: https://$DOMAIN"

say "7/7 Backup diário do banco (3h, guarda 14 dias)"
mkdir -p /var/backups/dohko
cat > /etc/cron.d/dohko-backup <<CRON
0 3 * * * root cd $DIR && docker compose exec -T db pg_dump -U dohko dohko | gzip > /var/backups/dohko/dohko-\$(date +\%F).sql.gz && find /var/backups/dohko -name '*.sql.gz' -mtime +14 -delete
CRON
echo "  ✓ /etc/cron.d/dohko-backup → /var/backups/dohko"

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null && echo "  ✓ Firewall (ufw): liberadas as portas 80 e 443."
fi

cat <<FIM

Dohko IA instalada em https://$DOMAIN

Próximos passos:
  1. Crie sua conta no site com o e-mail ${ADMIN:-que você colocar em ADMIN_EMAILS}.
  2. Configure as chaves (IA, Stripe, e-mail, login corporativo):
       cd $DIR && sh scripts/configurar.sh
  3. No painel do Stripe, crie o webhook https://$DOMAIN/webhooks/stripe
     (eventos: invoice.paid, checkout.session.completed, customer.subscription.deleted).
  4. Confira tudo em 📊 Painel → Status da configuração.

Atualizar depois:  cd $DIR && git pull && docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
FIM

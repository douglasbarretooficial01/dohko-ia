#!/usr/bin/env bash
# Backup diário do banco do Dohko IA (Postgres no container dohkoia-db-1).
# Gera ~/backups/dohko/dohko-AAAA-MM-DD_HHMM.sql.gz e apaga backups com mais de 30 dias.
# Chamado pelo crontab: 40 3 * * * ~/dohko-ia/scripts/backup-db.sh >> ~/backups/dohko/backup.log 2>&1
set -euo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:$PATH

CONTAINER="${CONTAINER:-dohkoia-db-1}"
DESTINO="${DESTINO:-$HOME/backups/dohko}"
DIAS="${DIAS:-30}"

mkdir -p "$DESTINO"
chmod 700 "$DESTINO"
umask 077

ARQ="$DESTINO/dohko-$(date +%Y-%m-%d_%H%M).sql.gz"
TMP="$ARQ.parcial"
trap 'rm -f "$TMP"' EXIT

echo "[$(date '+%F %T')] iniciando backup -> $ARQ"

# Usuário e banco vêm das variáveis do próprio container (sem expor senha)
docker exec "$CONTAINER" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges' \
  | gzip -9 > "$TMP"

# Confere se o gzip está íntegro e se o dump terminou
gzip -t "$TMP"
if ! zcat "$TMP" | tail -n 5 | grep -q "PostgreSQL database dump complete"; then
  echo "[$(date '+%F %T')] ERRO: dump incompleto" >&2
  exit 1
fi

mv "$TMP" "$ARQ"
echo "[$(date '+%F %T')] ok: $(du -h "$ARQ" | cut -f1)"

# Retenção
find "$DESTINO" -maxdepth 1 -name 'dohko-*.sql.gz' -type f -mtime +"$DIAS" -print -delete \
  | sed 's/^/  removido: /'

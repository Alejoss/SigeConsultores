#!/usr/bin/env bash
# Pull app image from GHCR and restart production compose.
# Reads APP_IMAGE, GHCR_USERNAME, GHCR_TOKEN from the shell or from .env.production.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

ENV_FILE="${ROOT}/.env.production"

if [ ! -f "$ENV_FILE" ]; then
  echo ".env.production not found at $ENV_FILE" >&2
  exit 1
fi

# shellcheck source=scripts/load-env-file.sh
. "${ROOT}/scripts/load-env-file.sh"

# Workflow/CD puede enviar la imagen y las credenciales vigentes antes de ejecutar este script.
# Se conservan para que una copia antigua en .env.production no las sobrescriba.
_SAVED_APP_IMAGE="${APP_IMAGE:-}"
_SAVED_GHCR_USERNAME="${GHCR_USERNAME:-}"
_SAVED_GHCR_TOKEN="${GHCR_TOKEN:-}"
load_env_file_keys "$ENV_FILE" APP_IMAGE GHCR_USERNAME GHCR_TOKEN
if [ -n "$_SAVED_APP_IMAGE" ]; then
  export APP_IMAGE="$_SAVED_APP_IMAGE"
fi
if [ -n "$_SAVED_GHCR_USERNAME" ]; then
  export GHCR_USERNAME="$_SAVED_GHCR_USERNAME"
fi
if [ -n "$_SAVED_GHCR_TOKEN" ]; then
  export GHCR_TOKEN="$_SAVED_GHCR_TOKEN"
fi

if [ -z "${APP_IMAGE:-}" ]; then
  echo "APP_IMAGE is required (set in .env.production or export before running)" >&2
  exit 1
fi

if [ -z "${GHCR_USERNAME:-}" ] || [ -z "${GHCR_TOKEN:-}" ]; then
  echo "GHCR_USERNAME and GHCR_TOKEN are required in .env.production or in the environment" >&2
  exit 1
fi

COMPOSE=(docker compose --env-file "$ENV_FILE" -f docker-compose.prod.yml)

echo "Current application status before deployment (read-only diagnostics):"
"${COMPOSE[@]}" ps app || true
"${COMPOSE[@]}" logs app --tail 60 || true

echo "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USERNAME" --password-stdin

# La cache e imágenes Docker que no utiliza ningún contenedor pueden crecer entre
# despliegues. Se eliminan antes del pull, sin tocar volúmenes ni contenedores
# activos: la base de datos y la aplicación vigente permanecen intactas.
echo "Reclaiming unused Docker cache before pulling the new image..."
docker system df || true
docker system prune --all --force
docker system df || true
df -h "$ROOT" /var/lib/docker || true

"${COMPOSE[@]}" pull app
"${COMPOSE[@]}" up -d mysql

# Wait until MySQL accepts connections (recreate after env change can take longer than a few seconds).
echo "Waiting for MySQL to become ready..."
MYSQL_READY=0
for _ in $(seq 1 60); do
  if "${COMPOSE[@]}" exec -T mysql sh -c 'mysqladmin ping -h 127.0.0.1 -uroot -p"$MYSQL_ROOT_PASSWORD" --silent' >/dev/null 2>&1; then
    MYSQL_READY=1
    break
  fi
  sleep 2
done
if [ "$MYSQL_READY" -ne 1 ]; then
  echo "MySQL did not become ready in time; deployment aborted." >&2
  "${COMPOSE[@]}" logs mysql --tail 80 >&2 || true
  exit 1
fi
echo "MySQL is ready."

# Ensure the application schema exists before mysqldump (ping alone is not enough).
echo "Waiting for database schema to be available..."
SCHEMA_READY=0
for _ in $(seq 1 30); do
  if "${COMPOSE[@]}" exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -e "USE \`$MYSQL_DATABASE\`"' >/dev/null 2>&1; then
    SCHEMA_READY=1
    break
  fi
  sleep 2
done
if [ "$SCHEMA_READY" -ne 1 ]; then
  echo "Configured MYSQL_DATABASE schema is not available inside MySQL; listing schemas:" >&2
  "${COMPOSE[@]}" exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -e "SHOW DATABASES;"' >&2 || true
  echo "Deployment aborted." >&2
  exit 1
fi
echo "Database schema is available."

# Respaldo transaccional obligatorio antes de cambiar la versión de la aplicación.
# Se conserva en el servidor de producción y se valida antes de continuar.
BACKUP_DIR="${ROOT}/backups"
mkdir -p "$BACKUP_DIR"
BACKUP_FILE="${BACKUP_DIR}/isge360-predeploy-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
echo "Creating pre-deployment database backup: ${BACKUP_FILE}"
"${COMPOSE[@]}" exec -T mysql sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --quick --lock-tables=false "$MYSQL_DATABASE"' \
  | gzip -c > "$BACKUP_FILE"
if [ ! -s "$BACKUP_FILE" ]; then
  echo "Database backup failed or is empty; deployment aborted." >&2
  exit 1
fi
gzip -t "$BACKUP_FILE"
sha256sum "$BACKUP_FILE" | tee "${BACKUP_FILE}.sha256"
echo "Pre-deployment backup verified."

"${COMPOSE[@]}" up -d app
echo "Waiting for the application HTTP endpoint after startup..."
APP_READY=0
for _ in $(seq 1 60); do
  if "${COMPOSE[@]}" exec -T app node -e 'fetch("http://127.0.0.1:" + (process.env.PORT || "3000") + "/api/auth/session/me", { signal: AbortSignal.timeout(3000) }).then(r => process.exit(r.status === 200 ? 0 : 1)).catch(() => process.exit(1))' >/dev/null 2>&1; then
    APP_READY=1
    break
  fi
  sleep 2
done
"${COMPOSE[@]}" ps app || true
"${COMPOSE[@]}" logs app --tail 100 || true
if [ "$APP_READY" -ne 1 ]; then
  echo "Application HTTP health check failed; deployment is NOT successful." >&2
  exit 1
fi
echo "Application HTTP health verified."
docker image prune -f

echo "Deployment finished (image: ${APP_IMAGE})"

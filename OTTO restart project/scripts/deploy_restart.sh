#!/usr/bin/env bash
set -euo pipefail

# Safe unified deployment script for OttoRestart (never touches OttoFlow or restart_db/restart_redis volumes).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

WITH_BACKUP=false
SKIP_FRONTEND=false
SKIP_BACKEND=false

for arg in "$@"; do
  case "$arg" in
    --with-backup) WITH_BACKUP=true ;;
    --skip-frontend) SKIP_FRONTEND=true ;;
    --skip-backend) SKIP_BACKEND=true ;;
    -h|--help)
      echo "Usage: $0 [--with-backup] [--skip-frontend] [--skip-backend]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

SERVICES=()
if [[ "$SKIP_BACKEND" == "false" ]]; then
  SERVICES+=(restart_backend restart_worker restart_import_worker restart_dispatcher restart_beat)
fi
if [[ "$SKIP_FRONTEND" == "false" ]]; then
  SERVICES+=(restart_frontend)
fi

if [[ ${#SERVICES[@]} -eq 0 ]]; then
  echo "Nothing to deploy (both --skip-backend and --skip-frontend set)." >&2
  exit 2
fi

if [[ "$WITH_BACKUP" == "true" ]]; then
  echo "[deploy_restart] Creating pre-deploy PostgreSQL backup..."
  "$SCRIPT_DIR/backup_restart_db.sh"
fi

cd "$PROJECT_DIR"
echo "[deploy_restart] Rebuilding and restarting: ${SERVICES[*]}"
docker compose --profile workers --profile scheduler up -d --build --no-deps "${SERVICES[@]}"

echo "[deploy_restart] Waiting for healthy status..."
wait_healthy() {
  local svc="$1"
  local container="ottorestartproject-${svc}-1"
  local deadline=$((SECONDS + 90))
  while (( SECONDS < deadline )); do
    local status
    status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container" 2>/dev/null || echo "missing")"
    if [[ "$status" == "healthy" || "$status" == "running" ]]; then
      echo "  - ${svc}: ${status}"
      return 0
    fi
    sleep 2
  done
  echo "  - ${svc}: FAILED (status=${status:-unknown})" >&2
  return 1
}

for svc in "${SERVICES[@]}"; do
  wait_healthy "$svc"
done

echo "[deploy_restart] Current OttoRestart stack status:"
docker compose --profile workers --profile scheduler ps

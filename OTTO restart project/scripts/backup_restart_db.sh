#!/usr/bin/env bash
set -euo pipefail

# Automated PostgreSQL custom-format backup for OttoRestart with archive verification and retention.
# Never prints credentials or touches OttoFlow databases.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BACKUP_DIR="${OTTORESTART_BACKUP_DIR:-$PROJECT_DIR/backups}"
CONTAINER="${OTTORESTART_DB_CONTAINER:-ottorestartproject-restart_db-1}"
RETENTION_DAYS="${OTTORESTART_BACKUP_RETENTION_DAYS:-14}"
MIN_KEEP="${OTTORESTART_BACKUP_MIN_KEEP:-3}"

umask 077
mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date -u +%Y%m%d_%H%M%S)"
TARGET_FILE="$BACKUP_DIR/restart_db_${TIMESTAMP}.dump"
TMP_FILE="${TARGET_FILE}.tmp"

cleanup_tmp() {
  rm -f "$TMP_FILE"
}
trap cleanup_tmp EXIT

echo "[backup_restart_db] Starting backup at $(date -u +%Y-%m-%dT%H:%M:%SZ)"

if ! docker inspect --format '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -qx "true"; then
  echo "[backup_restart_db] ERROR: container $CONTAINER is not running." >&2
  exit 1
fi

docker exec "$CONTAINER" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-privileges' > "$TMP_FILE"

if [[ ! -s "$TMP_FILE" ]]; then
  echo "[backup_restart_db] ERROR: backup file is empty." >&2
  exit 1
fi

# Verify archive integrity via pg_restore --list inside the postgres container
if ! docker exec -i "$CONTAINER" pg_restore --list > /dev/null < "$TMP_FILE"; then
  echo "[backup_restart_db] ERROR: pg_restore archive verification failed." >&2
  exit 1
fi

mv "$TMP_FILE" "$TARGET_FILE"
trap - EXIT

SIZE_HUMAN="$(du -h "$TARGET_FILE" | cut -f1)"
echo "[backup_restart_db] Verified backup saved: $(basename "$TARGET_FILE") (${SIZE_HUMAN})"

# Retention pruning while always preserving at least MIN_KEEP newest dumps
mapfile -t ALL_DUMPS < <(ls -1t "$BACKUP_DIR"/restart_db_*.dump 2>/dev/null || true)
TOTAL_DUMPS=${#ALL_DUMPS[@]}

if (( TOTAL_DUMPS > MIN_KEEP )); then
  KEPT=0
  DELETED=0
  NOW_EPOCH="$(date +%s)"
  MAX_AGE_SECONDS=$((RETENTION_DAYS * 86400))
  for dump_path in "${ALL_DUMPS[@]}"; do
    KEPT=$((KEPT + 1))
    if (( KEPT <= MIN_KEEP )); then
      continue
    fi
    FILE_EPOCH="$(stat -c %Y "$dump_path" 2>/dev/null || echo "$NOW_EPOCH")"
    if (( NOW_EPOCH - FILE_EPOCH > MAX_AGE_SECONDS )); then
      rm -f "$dump_path"
      DELETED=$((DELETED + 1))
    fi
  done
  if (( DELETED > 0 )); then
    echo "[backup_restart_db] Pruned ${DELETED} backup(s) older than ${RETENTION_DAYS} days."
  fi
fi

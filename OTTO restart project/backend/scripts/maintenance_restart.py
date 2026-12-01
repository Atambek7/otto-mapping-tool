"""CLI entrypoint for OttoRestart safe maintenance (dry-run by default)."""

from __future__ import annotations

import argparse
import json
import os
import sys

from sqlalchemy import create_engine

from services.maintenance_service import (
    prune_expired_idempotency_keys,
    prune_orphaned_media_files,
)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="OttoRestart safe maintenance (dry-run by default).")
    parser.add_argument("--apply", action="store_true", help="Actually delete expired keys and orphaned media.")
    parser.add_argument("--idempotency-days", type=int, default=30, help="Retention days for restart_idempotency_keys.")
    parser.add_argument("--media-min-age-hours", type=int, default=48, help="Minimum age in hours before an unreferenced media file is eligible for removal.")
    parser.add_argument(
        "--media-dir",
        default=os.environ.get("OTTORESTART_MEDIA_STORAGE_DIR", "/app/storage/media"),
        help="Media storage directory path.",
    )
    args = parser.parse_args(argv)

    database_url = os.environ.get("OTTORESTART_DATABASE_URL", "").strip()
    if not database_url:
        print("OTTORESTART_DATABASE_URL is required.", file=sys.stderr)
        return 2

    dry_run = not args.apply
    engine = create_engine(database_url, pool_pre_ping=True)
    try:
        with engine.begin() as conn:
            idem_report = prune_expired_idempotency_keys(
                conn,
                retention_days=args.idempotency_days,
                dry_run=dry_run,
            )
            media_report = prune_orphaned_media_files(
                conn,
                media_dir=args.media_dir,
                min_age_hours=args.media_min_age_hours,
                dry_run=dry_run,
            )
    finally:
        engine.dispose()

    print(json.dumps({"idempotency": idem_report, "media": media_report}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

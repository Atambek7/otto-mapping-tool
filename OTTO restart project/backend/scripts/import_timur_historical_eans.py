"""Idempotent CLI loader for Timur's November 2025 JV/XL historical old->new EAN files."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from sqlalchemy import create_engine

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from services.historical_ean_service import (  # noqa: E402
    TIMUR_NOV_2025_SOURCE_LABEL,
    backfill_historical_ean_links,
    import_historical_ean_xlsx,
)

DEFAULT_FILES: dict[str, Path] = {
    "JV": BACKEND_ROOT / "timur_eans" / "Timur_old_new_EAN_без_1220_совпадений.xlsx",
    "XL": BACKEND_ROOT / "timur_eans" / "XL_OLD_NEW_EAN_10195_без_583.xlsx",
}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Import Timur Nov 2025 historical old->new EAN mappings.")
    parser.add_argument("--apply", action="store_true", help="Commit changes to the configured database.")
    parser.add_argument("--jv-file", type=Path, default=DEFAULT_FILES["JV"])
    parser.add_argument("--xl-file", type=Path, default=DEFAULT_FILES["XL"])
    parser.add_argument("--source-label", default=TIMUR_NOV_2025_SOURCE_LABEL)
    args = parser.parse_args(argv)

    database_url = os.environ.get("OTTORESTART_DATABASE_URL", "").strip()
    if not database_url:
        raise SystemExit("OTTORESTART_DATABASE_URL is required.")

    engine = create_engine(database_url, pool_pre_ping=True)
    summary: dict[str, object] = {"applied": bool(args.apply), "accounts": {}}
    try:
        with engine.connect() as conn:
            tx = conn.begin()
            try:
                for account, file_path in (("JV", args.jv_file), ("XL", args.xl_file)):
                    imp = import_historical_ean_xlsx(
                        conn,
                        account=account,
                        file_path=file_path,
                        source_label=args.source_label,
                    )
                    backfill = backfill_historical_ean_links(conn, account=account)
                    summary["accounts"][account] = {"import": imp, "backfill": backfill}
                if args.apply:
                    tx.commit()
                else:
                    tx.rollback()
            except Exception:
                tx.rollback()
                raise
    finally:
        engine.dispose()

    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

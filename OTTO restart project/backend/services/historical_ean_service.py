"""Account-scoped historical old->new EAN registry and automatic OTTO Library linking."""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.engine import Connection

logger = logging.getLogger(__name__)

TIMUR_NOV_2025_SOURCE_LABEL = "TIMUR_NOV_2025_RELAUNCH"
ALLOWED_ACCOUNTS = frozenset({"JV", "XL"})
_EAN_RE = re.compile(r"^\d{8,14}$")
_IMPORT_CHUNK_SIZE = 1000


def _normalize_ean(raw: Any) -> str | None:
    if raw is None:
        return None
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        if isinstance(raw, float) and not raw.is_integer():
            return None
        value = str(int(raw))
    else:
        value = str(raw).strip()
        if value.endswith(".0") and value[:-2].isdigit():
            value = value[:-2]
    return value if _EAN_RE.fullmatch(value) else None


def _normalize_header(raw: Any) -> str:
    if raw is None:
        return ""
    return re.sub(r"[^a-z0-9]+", "_", str(raw).strip().casefold()).strip("_")


def _extract_sheet_pairs(worksheet: Any) -> list[tuple[str, str]]:
    old_col: int | None = None
    new_col: int | None = None
    pairs: list[tuple[str, str]] = []
    for row_index, row in enumerate(worksheet.iter_rows(values_only=True)):
        if not row or not any(v is not None and str(v).strip() != "" for v in row):
            continue
        if old_col is None or new_col is None:
            headers = [_normalize_header(cell) for cell in row]
            for idx, header in enumerate(headers):
                if header in {"old_ean", "source_ean", "old"} and old_col is None:
                    old_col = idx
                elif header in {"new_ean", "target_ean", "new"} and new_col is None:
                    new_col = idx
            if old_col is not None and new_col is not None:
                continue
            # Fallback for headerless 2-column sheets if first row already contains valid EANs
            if row_index == 0 and len(row) >= 2 and _normalize_ean(row[0]) and _normalize_ean(row[1]):
                old_col, new_col = 0, 1
            else:
                continue
        if len(row) <= max(old_col, new_col):
            continue
        old_ean = _normalize_ean(row[old_col])
        new_ean = _normalize_ean(row[new_col])
        if old_ean and new_ean and old_ean != new_ean:
            pairs.append((old_ean, new_ean))
    return pairs


def import_historical_ean_xlsx(
    connection: Connection,
    *,
    account: str,
    file_path: str | Path,
    source_label: str = TIMUR_NOV_2025_SOURCE_LABEL,
) -> dict[str, Any]:
    """Import an account-scoped Timur old->new EAN Excel file into historical_ean_mappings."""
    normalized_account = str(account or "").strip().upper()
    if normalized_account not in ALLOWED_ACCOUNTS:
        raise ValueError("account must be JV or XL")

    path = Path(file_path)
    if not path.is_file():
        raise FileNotFoundError(f"Historical EAN workbook not found: {path}")

    import openpyxl

    workbook = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        sheet_names = list(workbook.sheetnames)
        if not sheet_names:
            return {
                "account": normalized_account,
                "sourceFile": path.name,
                "sourceLabel": source_label,
                "totalPairs": 0,
                "ambiguousOldEanCount": 0,
                "upsertedCount": 0,
            }

        # Primary sheet is always the first sheet (EAN old-new / OLD_NEW_10195).
        primary_pairs = _extract_sheet_pairs(workbook[sheet_names[0]])
        merged: dict[str, tuple[str, bool]] = {
            new_ean: (old_ean, False) for old_ean, new_ean in primary_pairs
        }

        # Do not ignore ambiguous-old-EAN sheets (e.g. XL 'OLD_неоднозначные').
        ambiguous_sheets = [
            name for name in sheet_names[1:]
            if "неоднознач" in name.casefold() or "ambig" in name.casefold()
        ]
        for amb_sheet in ambiguous_sheets:
            for old_ean, new_ean in _extract_sheet_pairs(workbook[amb_sheet]):
                existing = merged.get(new_ean)
                merged[new_ean] = (existing[0] if existing else old_ean, True)
    finally:
        workbook.close()

    rows_to_upsert = [
        {
            "account": normalized_account,
            "old_ean": old_ean,
            "new_ean": new_ean,
            "source_label": source_label,
            "source_file": path.name,
            "is_ambiguous_old_ean": is_ambiguous,
        }
        for new_ean, (old_ean, is_ambiguous) in sorted(merged.items())
    ]

    for offset in range(0, len(rows_to_upsert), _IMPORT_CHUNK_SIZE):
        chunk = rows_to_upsert[offset : offset + _IMPORT_CHUNK_SIZE]
        connection.execute(
            text(
                """
                INSERT INTO historical_ean_mappings (
                    account, data_scope, old_ean, new_ean, source_label, source_file, is_ambiguous_old_ean
                ) VALUES (
                    :account, 'PRODUCTION', :old_ean, :new_ean, :source_label, :source_file, :is_ambiguous_old_ean
                )
                ON CONFLICT (account, data_scope, new_ean) DO UPDATE SET
                    old_ean = EXCLUDED.old_ean,
                    source_label = EXCLUDED.source_label,
                    source_file = EXCLUDED.source_file,
                    is_ambiguous_old_ean = historical_ean_mappings.is_ambiguous_old_ean OR EXCLUDED.is_ambiguous_old_ean
                """
            ),
            chunk,
        )

    ambiguous_count = sum(1 for item in rows_to_upsert if item["is_ambiguous_old_ean"])
    return {
        "account": normalized_account,
        "sourceFile": path.name,
        "sourceLabel": source_label,
        "totalPairs": len(rows_to_upsert),
        "ambiguousOldEanCount": ambiguous_count,
        "upsertedCount": len(rows_to_upsert),
    }


def materialize_historical_ean_link_for_product(
    connection: Connection,
    *,
    account: str,
    source_product_id: str,
    candidate_ean: str | None,
) -> dict[str, Any] | None:
    """Attach an ACTIVE old_ean->new_ean OTTO Library link if candidate_ean matches Timur's registry."""
    normalized_account = str(account or "").strip().upper()
    normalized_ean = _normalize_ean(candidate_ean)
    if normalized_account not in ALLOWED_ACCOUNTS or not normalized_ean or not source_product_id:
        return None

    mapping = connection.execute(
        text(
            """
            SELECT id::text AS id, old_ean, new_ean, source_label, source_file,
                   is_ambiguous_old_ean, linked_ean_link_id::text AS linked_ean_link_id
            FROM historical_ean_mappings
            WHERE account = :account AND data_scope = 'PRODUCTION' AND new_ean = :new_ean
            FOR UPDATE
            """
        ),
        {"account": normalized_account, "new_ean": normalized_ean},
    ).mappings().first()
    if mapping is None:
        return None

    existing_link = connection.execute(
        text(
            """
            SELECT id::text AS id, source_ean, new_ean, status
            FROM ean_links
            WHERE account = :account AND data_scope = 'PRODUCTION'
              AND new_ean = :new_ean AND status <> 'DEACTIVATED'
            LIMIT 1
            """
        ),
        {"account": normalized_account, "new_ean": normalized_ean},
    ).mappings().first()
    if existing_link is not None:
        if mapping["linked_ean_link_id"] != existing_link["id"]:
            connection.execute(
                text(
                    "UPDATE historical_ean_mappings SET linked_ean_link_id = CAST(:link_id AS uuid), "
                    "linked_at = COALESCE(linked_at, CURRENT_TIMESTAMP) WHERE id = CAST(:id AS uuid)"
                ),
                {"link_id": existing_link["id"], "id": mapping["id"]},
            )
        return {
            "created": False,
            "linkId": existing_link["id"],
            "oldEan": existing_link["source_ean"],
            "newEan": existing_link["new_ean"],
            "sourceLabel": mapping["source_label"],
        }

    # Ensure new_ean exists in ean_pool under the same (account, PRODUCTION) scope
    # as QUARANTINED / INELIGIBLE so it satisfies FK constraints and is never issued as AVAILABLE.
    pool_row = connection.execute(
        text("SELECT account, data_scope FROM ean_pool WHERE ean = :ean FOR UPDATE"),
        {"ean": normalized_ean},
    ).mappings().first()
    if pool_row is not None:
        if pool_row["account"] != normalized_account or pool_row["data_scope"] != "PRODUCTION":
            logger.warning(
                "Skipping historical EAN link for account=%s new_ean=%s: ean_pool conflict (account=%s, scope=%s)",
                normalized_account,
                normalized_ean,
                pool_row["account"],
                pool_row["data_scope"],
            )
            return None
    else:
        connection.execute(
            text(
                """
                INSERT INTO ean_pool (
                    ean, account, data_scope, status, provenance_source,
                    eligibility_status, quarantined_at, quarantine_reason,
                    imported_by, imported_at
                ) VALUES (
                    :ean, :account, 'PRODUCTION', 'QUARANTINED', 'LEGACY_REGISTRY_BACKFILL',
                    'INELIGIBLE', CURRENT_TIMESTAMP, :reason,
                    'system:historical-ean', CURRENT_TIMESTAMP
                )
                """
            ),
            {
                "ean": normalized_ean,
                "account": normalized_account,
                "reason": mapping["source_label"],
            },
        )

    link_id = str(uuid4())
    connection.execute(
        text(
            """
            INSERT INTO ean_links (
                id, account, data_scope, source_product_id, source_ean, new_ean, status, operation_id
            ) VALUES (
                CAST(:id AS uuid), :account, 'PRODUCTION', CAST(:source_product_id AS uuid),
                :source_ean, :new_ean, 'ACTIVE', NULL
            )
            """
        ),
        {
            "id": link_id,
            "account": normalized_account,
            "source_product_id": source_product_id,
            "source_ean": mapping["old_ean"],
            "new_ean": normalized_ean,
        },
    )
    connection.execute(
        text(
            "UPDATE historical_ean_mappings SET linked_ean_link_id = CAST(:link_id AS uuid), "
            "linked_at = CURRENT_TIMESTAMP WHERE id = CAST(:id AS uuid)"
        ),
        {"link_id": link_id, "id": mapping["id"]},
    )
    connection.execute(
        text(
            """
            INSERT INTO restart_events (
                id, account, data_scope, event_type, entity_type, entity_id, summary, metadata_json
            ) VALUES (
                CAST(:id AS uuid), :account, 'PRODUCTION', 'HISTORICAL_EAN_LINK_ATTACHED',
                'EAN_LINK', :link_id, :summary, CAST(:metadata AS jsonb)
            )
            """
        ),
        {
            "id": str(uuid4()),
            "account": normalized_account,
            "link_id": link_id,
            "summary": f"Присвоена историческая связь Тимура (ноябрь 2025): {mapping['old_ean']} -> {normalized_ean}",
            "metadata": json.dumps(
                {
                    "oldEan": mapping["old_ean"],
                    "newEan": normalized_ean,
                    "sourceProductId": source_product_id,
                    "sourceLabel": mapping["source_label"],
                    "sourceFile": mapping["source_file"],
                    "isAmbiguousOldEan": bool(mapping["is_ambiguous_old_ean"]),
                },
                separators=(",", ":"),
            ),
        },
    )
    return {
        "created": True,
        "linkId": link_id,
        "oldEan": mapping["old_ean"],
        "newEan": normalized_ean,
        "sourceLabel": mapping["source_label"],
    }


def backfill_historical_ean_links(
    connection: Connection,
    *,
    account: str,
) -> dict[str, Any]:
    """Attach historical Timur links for all existing production source_products matching new_ean."""
    normalized_account = str(account or "").strip().upper()
    if normalized_account not in ALLOWED_ACCOUNTS:
        raise ValueError("account must be JV or XL")

    matches = connection.execute(
        text(
            """
            SELECT sp.id::text AS source_product_id, sp.aftercool_ean AS candidate_ean
            FROM source_products sp
            JOIN historical_ean_mappings hm
              ON hm.account = sp.account
             AND hm.data_scope = sp.data_scope
             AND hm.new_ean = sp.aftercool_ean
            WHERE sp.account = :account
              AND sp.data_scope = 'PRODUCTION'
              AND hm.linked_ean_link_id IS NULL
            ORDER BY sp.id
            """
        ),
        {"account": normalized_account},
    ).mappings().all()

    created = 0
    already_linked = 0
    skipped = 0
    for row in matches:
        result = materialize_historical_ean_link_for_product(
            connection,
            account=normalized_account,
            source_product_id=row["source_product_id"],
            candidate_ean=row["candidate_ean"],
        )
        if result is None:
            skipped += 1
        elif result["created"]:
            created += 1
        else:
            already_linked += 1
    return {
        "account": normalized_account,
        "matchedProducts": len(matches),
        "createdLinks": created,
        "alreadyLinked": already_linked,
        "skipped": skipped,
    }

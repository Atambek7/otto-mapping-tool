"""Safe maintenance routines for OttoRestart storage and operational metadata.

All operations default to dry_run=True and never mutate business records
(source_products, ean_links, restart_operations, ean_pool).
"""

from __future__ import annotations

import re
import time
from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection

_UPSCALED_FILE_RE = re.compile(r"upscaled_[A-Za-z0-9_.-]+\.jpg")


def prune_expired_idempotency_keys(
    conn: Connection,
    *,
    retention_days: int = 30,
    dry_run: bool = True,
) -> dict[str, Any]:
    """Delete (or count in dry_run) restart_idempotency_keys older than retention_days."""
    days = int(retention_days)
    if days < 1:
        raise ValueError("retention_days must be >= 1")

    if dry_run:
        eligible = int(
            conn.execute(
                text(
                    "SELECT COUNT(*) FROM restart_idempotency_keys "
                    "WHERE created_at < CURRENT_TIMESTAMP - make_interval(days => :days)"
                ),
                {"days": days},
            ).scalar_one()
        )
        return {
            "dryRun": True,
            "retentionDays": days,
            "eligibleCount": eligible,
            "deletedCount": 0,
        }

    result = conn.execute(
        text(
            "DELETE FROM restart_idempotency_keys "
            "WHERE created_at < CURRENT_TIMESTAMP - make_interval(days => :days)"
        ),
        {"days": days},
    )
    deleted = int(result.rowcount or 0)
    return {
        "dryRun": False,
        "retentionDays": days,
        "eligibleCount": deleted,
        "deletedCount": deleted,
    }


def _collect_referenced_media_filenames(
    conn: Connection,
    *,
    published_retention_days: int = 7,
) -> set[str]:
    """Return upscaled_*.jpg filenames still needed by active/recent operations or source rows."""
    retention = max(1, int(published_retention_days))
    referenced: set[str] = set()
    queries = (
        (
            "SELECT sp.image_url FROM source_products sp "
            "WHERE sp.image_url LIKE '%upscaled_%' "
            "AND ("
            "  NOT EXISTS (SELECT 1 FROM restart_operations op WHERE op.source_product_id = sp.id AND op.account = sp.account AND op.data_scope = sp.data_scope) "
            "  OR EXISTS ("
            "    SELECT 1 FROM restart_operations op WHERE op.source_product_id = sp.id AND op.account = sp.account AND op.data_scope = sp.data_scope "
            "    AND (op.status NOT IN ('PUBLISHED', 'CANCELLED', 'FAILED') OR op.updated_at >= CURRENT_TIMESTAMP - make_interval(days => :retention))"
            "  )"
            ")"
        ),
        (
            "SELECT sp.attributes_json::text FROM source_products sp "
            "WHERE sp.attributes_json::text LIKE '%upscaled_%' "
            "AND ("
            "  NOT EXISTS (SELECT 1 FROM restart_operations op WHERE op.source_product_id = sp.id AND op.account = sp.account AND op.data_scope = sp.data_scope) "
            "  OR EXISTS ("
            "    SELECT 1 FROM restart_operations op WHERE op.source_product_id = sp.id AND op.account = sp.account AND op.data_scope = sp.data_scope "
            "    AND (op.status NOT IN ('PUBLISHED', 'CANCELLED', 'FAILED') OR op.updated_at >= CURRENT_TIMESTAMP - make_interval(days => :retention))"
            "  )"
            ")"
        ),
        (
            "SELECT rev.payload_json::text FROM operation_revisions rev "
            "JOIN restart_operations op ON op.id = rev.operation_id AND op.account = rev.account AND op.data_scope = rev.data_scope "
            "WHERE rev.payload_json::text LIKE '%upscaled_%' "
            "AND ("
            "  op.status NOT IN ('PUBLISHED', 'CANCELLED', 'FAILED') "
            "  OR op.updated_at >= CURRENT_TIMESTAMP - make_interval(days => :retention) "
            "  OR EXISTS (SELECT 1 FROM restart_items ri WHERE ri.revision_id = rev.id AND ri.account = rev.account AND ri.data_scope = rev.data_scope AND ri.status NOT IN ('PUBLISHED', 'CANCELLED', 'FAILED'))"
            ")"
        ),
        (
            "SELECT rev.content_json::text FROM operation_revisions rev "
            "JOIN restart_operations op ON op.id = rev.operation_id AND op.account = rev.account AND op.data_scope = rev.data_scope "
            "WHERE rev.content_json::text LIKE '%upscaled_%' "
            "AND ("
            "  op.status NOT IN ('PUBLISHED', 'CANCELLED', 'FAILED') "
            "  OR op.updated_at >= CURRENT_TIMESTAMP - make_interval(days => :retention) "
            "  OR EXISTS (SELECT 1 FROM restart_items ri WHERE ri.revision_id = rev.id AND ri.account = rev.account AND ri.data_scope = rev.data_scope AND ri.status NOT IN ('PUBLISHED', 'CANCELLED', 'FAILED'))"
            ")"
        ),
    )
    for sql in queries:
        for (raw_text,) in conn.execute(text(sql), {"retention": retention}):
            if not raw_text:
                continue
            for match in _UPSCALED_FILE_RE.findall(str(raw_text)):
                referenced.add(match)
    return referenced


def prune_orphaned_media_files(
    conn: Connection,
    *,
    media_dir: str | Path,
    min_age_hours: int = 48,
    published_retention_days: int = 7,
    dry_run: bool = True,
    now_epoch: float | None = None,
) -> dict[str, Any]:
    """Remove upscaled_*.jpg files older than min_age_hours that have zero active DB references."""
    hours = int(min_age_hours)
    if hours < 1:
        raise ValueError("min_age_hours must be >= 1")
    retention = int(published_retention_days)
    if retention < 1:
        raise ValueError("published_retention_days must be >= 1")

    root = Path(media_dir)
    if not root.is_dir():
        return {
            "dryRun": dry_run,
            "mediaDir": str(root),
            "minAgeHours": hours,
            "publishedRetentionDays": retention,
            "scannedCount": 0,
            "referencedCount": 0,
            "orphanCount": 0,
            "deletedCount": 0,
            "reclaimedBytes": 0,
        }

    referenced = _collect_referenced_media_filenames(conn, published_retention_days=retention)
    cutoff_epoch = (time.time() if now_epoch is None else float(now_epoch)) - (hours * 3600.0)

    scanned = 0
    orphans: list[tuple[Path, int]] = []
    for entry in sorted(root.iterdir()):
        if not entry.is_file():
            continue
        if not _UPSCALED_FILE_RE.fullmatch(entry.name):
            continue
        scanned += 1
        if entry.name in referenced:
            continue
        try:
            stat_info = entry.stat()
        except OSError:
            continue
        if stat_info.st_mtime > cutoff_epoch:
            continue
        orphans.append((entry, int(stat_info.st_size)))

    deleted = 0
    reclaimed = 0
    if not dry_run:
        for path, size_bytes in orphans:
            try:
                path.unlink(missing_ok=True)
                deleted += 1
                reclaimed += size_bytes
            except OSError:
                continue
    else:
        reclaimed = sum(size for _, size in orphans)

    return {
        "dryRun": dry_run,
        "mediaDir": str(root),
        "minAgeHours": hours,
        "publishedRetentionDays": retention,
        "scannedCount": scanned,
        "referencedCount": len(referenced),
        "orphanCount": len(orphans),
        "deletedCount": deleted,
        "reclaimedBytes": reclaimed,
    }

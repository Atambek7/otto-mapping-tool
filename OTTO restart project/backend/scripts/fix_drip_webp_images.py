"""Repair WEBP/unsupported images in scheduled and RESTRICTED OttoRestart Drip Feed items."""

from __future__ import annotations

import argparse
from copy import deepcopy
from datetime import datetime, timezone
import json
import os
import sys
from pathlib import Path
from typing import Any

from sqlalchemy import create_engine, text

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from integrations.otto_client import OttoMarketClient
from runtime_mode import RuntimeConfig, RuntimeMode
from services.drip_service import _enqueue_release
from services.image_processor import (
    IMAGE_NORMALIZER_METHOD,
    IMAGE_NORMALIZER_RESOURCE,
    IMAGE_NORMALIZER_SOURCE_REF,
    IMAGE_NORMALIZER_SYSTEM,
    normalize_candidate_images,
)
from services.operation_service import _record_event, append_operation_revision
from services.otto_processing_service import recheck_online_confirmation
from services.qc_service import record_operation_qc


def _has_webp_url(urls: list[str]) -> bool:
    return any(".webp" in url.casefold() for url in urls)


def _extract_media_urls(payload: dict[str, Any]) -> list[str]:
    otto_payload = payload.get("ottoProductPayload") or {}
    media_assets = otto_payload.get("mediaAssets") or []
    urls: list[str] = []
    for asset in media_assets:
        if isinstance(asset, dict):
            loc = str(asset.get("location") or "").strip()
            if loc:
                urls.append(loc)
    return urls


def _build_updated_snapshots(
    *,
    account: str,
    confirmed_ean: str,
    source_snapshot: dict[str, Any],
    content: dict[str, Any],
    payload: dict[str, Any],
    converted_map: dict[str, dict[str, Any]],
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    new_source_snapshot = deepcopy(source_snapshot)
    new_content = deepcopy(content)
    new_payload = deepcopy(payload)

    new_images: list[dict[str, Any]] = []
    for img in new_content.get("images") or []:
        if not isinstance(img, dict):
            continue
        url = str(img.get("url") or "").strip()
        refs = list(img.get("sourceRefs") or [])
        norm = converted_map.get(url)
        if norm and norm.get("normalizedUrl"):
            url = str(norm["normalizedUrl"])
            if IMAGE_NORMALIZER_SOURCE_REF not in refs:
                refs.append(IMAGE_NORMALIZER_SOURCE_REF)
        new_images.append({**img, "url": url, "sourceRefs": refs})
    new_content["images"] = new_images
    new_payload["images"] = new_images

    otto_payload = deepcopy(new_payload.get("ottoProductPayload") or {})
    new_media_assets: list[dict[str, Any]] = []
    for asset in otto_payload.get("mediaAssets") or []:
        if not isinstance(asset, dict):
            continue
        loc = str(asset.get("location") or "").strip()
        norm = converted_map.get(loc)
        if norm and norm.get("normalizedUrl"):
            loc = str(norm["normalizedUrl"])
        new_media_assets.append({**asset, "location": loc})
    otto_payload["mediaAssets"] = new_media_assets
    new_payload["ottoProductPayload"] = otto_payload

    refs_list = list(new_source_snapshot.get("references") or [])
    if not any(
        isinstance(ref, dict)
        and ref.get("system") == IMAGE_NORMALIZER_SYSTEM
        and ref.get("resource") == IMAGE_NORMALIZER_RESOURCE
        for ref in refs_list
    ):
        refs_list.append({
            "system": IMAGE_NORMALIZER_SYSTEM,
            "method": IMAGE_NORMALIZER_METHOD,
            "resource": IMAGE_NORMALIZER_RESOURCE,
            "account": account,
            "sourceEan": confirmed_ean,
        })
    new_source_snapshot["references"] = refs_list
    existing_norm = list(new_source_snapshot.get("imageNormalization") or [])
    new_source_snapshot["imageNormalization"] = existing_norm + [
        dict(entry) for entry in converted_map.values() if entry.get("formatConverted") or entry.get("upscaled")
    ]
    return new_source_snapshot, new_content, new_payload


def _find_scheduled_webp_items(conn, *, account: str, factory: str | None, batch_id: str | None) -> list[dict[str, Any]]:
    where = [
        "i.account = :account",
        "i.data_scope = 'PRODUCTION'",
        "i.status = 'SCHEDULED'",
        "o.submission_state = 'NEVER_SUBMITTED'",
        "((rev.payload_json->'ottoProductPayload'->'mediaAssets')::text ILIKE '%.webp%' "
        " OR (rev.content_json->'images')::text ILIKE '%.webp%')",
    ]
    params: dict[str, Any] = {"account": account}
    if factory:
        where.append("f.name = :factory")
        params["factory"] = factory
    if batch_id:
        where.append("b.id = :batch_id")
        params["batch_id"] = batch_id
    rows = conn.execute(
        text(
            "SELECT i.id AS item_id, i.batch_id::text, b.schedule_generation, i.scheduled_at, "
            "i.operation_id::text, o.version AS op_version, i.source_ean AS confirmed_ean, "
            "rev.source_snapshot_json, rev.content_json, rev.price_snapshot_json, rev.fulfillment_snapshot_json, "
            "rev.gtin_evidence_ids_json, rev.payload_json "
            "FROM restart_items i "
            "JOIN restart_batches b ON b.id = i.batch_id AND b.account = i.account AND b.data_scope = i.data_scope "
            "JOIN restart_factories f ON f.id = b.factory_id AND f.account = b.account "
            "JOIN restart_operations o ON o.id = i.operation_id AND o.account = i.account AND o.data_scope = i.data_scope "
            "JOIN operation_revisions rev ON rev.id = i.revision_id AND rev.account = i.account AND rev.data_scope = i.data_scope "
            f"WHERE {' AND '.join(where)} "
            "ORDER BY i.id"
        ),
        params,
    ).mappings().all()
    return [dict(r) for r in rows]


def _find_restricted_webp_items(conn, *, account: str, factory: str | None, batch_id: str | None) -> list[dict[str, Any]]:
    where = [
        "i.account = :account",
        "i.data_scope = 'PRODUCTION'",
        "i.status = 'NEEDS_REVIEW'",
        "i.last_error_code = 'MARKETPLACE_ONLINE_DEADLINE'",
        "o.submission_state = 'CONFIRMED'",
        "obs.market_place_status = 'RESTRICTED'",
        "obs.errors_json::text LIKE '%300011%'",
        "((rev.payload_json->'ottoProductPayload'->'mediaAssets')::text ILIKE '%.webp%')",
    ]
    params: dict[str, Any] = {"account": account}
    if factory:
        where.append("f.name = :factory")
        params["factory"] = factory
    if batch_id:
        where.append("b.id = :batch_id")
        params["batch_id"] = batch_id
    rows = conn.execute(
        text(
            "SELECT i.id AS item_id, i.batch_id::text, i.operation_id::text, "
            "o.target_sku, o.new_ean, rev.payload_json "
            "FROM restart_items i "
            "JOIN restart_batches b ON b.id = i.batch_id AND b.account = i.account AND b.data_scope = i.data_scope "
            "JOIN restart_factories f ON f.id = b.factory_id AND f.account = b.account "
            "JOIN restart_operations o ON o.id = i.operation_id AND o.account = i.account AND o.data_scope = i.data_scope "
            "JOIN operation_revisions rev ON rev.id = i.revision_id AND rev.account = i.account AND rev.data_scope = i.data_scope "
            "JOIN LATERAL ("
            "  SELECT obs0.market_place_status, obs0.errors_json "
            "  FROM otto_status_observations obs0 "
            "  WHERE obs0.account = o.account AND obs0.data_scope = o.data_scope "
            "    AND obs0.requested_sku = o.target_sku AND obs0.response_sku = o.target_sku "
            "    AND obs0.http_status = 200 "
            "  ORDER BY COALESCE(obs0.last_modified, obs0.observed_at) DESC, obs0.observed_at DESC, obs0.id DESC "
            "  LIMIT 1"
            ") obs ON TRUE "
            f"WHERE {' AND '.join(where)} "
            "ORDER BY i.id"
        ),
        params,
    ).mappings().all()
    return [dict(r) for r in rows]


def _convert_unique_webp_urls(
    *, account: str, urls: list[str], config: RuntimeConfig
) -> dict[str, dict[str, Any]]:
    import hashlib
    from urllib.parse import urlsplit
    from services.image_processor import PUBLIC_MEDIA_SUBPATH, validate_remote_image_url

    webp_urls = sorted({u for u in urls if ".webp" in u.casefold()})
    if not webp_urls:
        return {}

    storage_root = Path(config.media_storage_dir)
    parsed_base = urlsplit(str(config.public_base_url or "").strip().rstrip("/"))
    results: dict[str, dict[str, Any]] = {}
    remaining: list[str] = []
    for raw_url in webp_urls:
        clean = validate_remote_image_url(raw_url)
        url_hash = hashlib.sha256(clean.encode("utf-8")).hexdigest()[:12]
        matches = sorted(storage_root.glob(f"upscaled_{account}_{url_hash}_*.jpg"))
        if matches:
            fname = matches[-1].name
            entry = {
                "sourceUrl": clean,
                "normalizedUrl": f"https://{parsed_base.netloc}{PUBLIC_MEDIA_SUBPATH}/{fname}",
                "upscaled": False,
                "mirrored": False,
                "formatConverted": True,
                "filename": fname,
            }
            results[raw_url] = entry
            results[clean] = entry
        else:
            remaining.append(raw_url)

    if remaining:
        results.update(
            normalize_candidate_images(
                account=account,
                urls=remaining,
                public_base_url=config.public_base_url,
                storage_dir=config.media_storage_dir,
                max_workers=4,
                skip_unavailable=True,
            )
        )
    return results


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fix WEBP images in scheduled & RESTRICTED Drip Feed items")
    parser.add_argument("--account", required=True, choices=["JV", "XL"])
    parser.add_argument("--factory", help="Exact factory name, e.g. Bussy_(TR)")
    parser.add_argument("--batch-id", help="Optional specific batch UUID")
    parser.add_argument("--apply", action="store_true", help="Apply DB & storage changes (default is dry-run)")
    parser.add_argument(
        "--republish-restricted",
        action="store_true",
        help="Also convert and resubmit RESTRICTED items with 300011 MEDIA_ASSET_INVALID_TYPE to OTTO",
    )
    args = parser.parse_args(argv)

    db_url = os.environ.get("OTTORESTART_DATABASE_URL", "").strip()
    if not db_url:
        raise RuntimeError("OTTORESTART_DATABASE_URL is required.")
    config = RuntimeConfig.from_environment(os.environ)
    engine = create_engine(db_url, pool_pre_ping=True)

    with engine.connect() as conn:
        scheduled_items = _find_scheduled_webp_items(
            conn, account=args.account, factory=args.factory, batch_id=args.batch_id
        )
        restricted_items = _find_restricted_webp_items(
            conn, account=args.account, factory=args.factory, batch_id=args.batch_id
        )

    scheduled_urls = [u for row in scheduled_items for u in _extract_media_urls(row["payload_json"])]
    restricted_urls = [u for row in restricted_items for u in _extract_media_urls(row["payload_json"])]
    unique_scheduled_webp = {u for u in scheduled_urls if ".webp" in u.casefold()}
    unique_restricted_webp = {u for u in restricted_urls if ".webp" in u.casefold()}

    print(
        f"[{'APPLY' if args.apply else 'DRY-RUN'}] account={args.account} factory={args.factory or '*'} "
        f"scheduled_items={len(scheduled_items)} (unique_webp_urls={len(unique_scheduled_webp)}) "
        f"restricted_items={len(restricted_items)} (unique_webp_urls={len(unique_restricted_webp)})"
    )
    if not args.apply:
        return 0

    all_urls_to_convert = list(unique_scheduled_webp)
    if args.republish_restricted:
        all_urls_to_convert.extend(unique_restricted_webp)
    converted_map = _convert_unique_webp_urls(account=args.account, urls=all_urls_to_convert, config=config)
    print(f"Converted {len({v['normalizedUrl'] for v in converted_map.values()})} unique WEBP images -> /restart/media/*.jpg")

    fixed_scheduled = 0
    skipped_scheduled = 0
    now = datetime.now(timezone.utc)
    for row in scheduled_items:
        media_urls = _extract_media_urls(row["payload_json"])
        if not any(u in converted_map for u in media_urls):
            skipped_scheduled += 1
            continue
        new_src, new_content, new_payload = _build_updated_snapshots(
            account=args.account,
            confirmed_ean=str(row["confirmed_ean"]),
            source_snapshot=row["source_snapshot_json"],
            content=row["content_json"],
            payload=row["payload_json"],
            converted_map=converted_map,
        )
        with engine.begin() as conn:
            rev_res = append_operation_revision(
                conn,
                account=args.account,
                operation_id=row["operation_id"],
                expected_version=int(row["op_version"]),
                source_snapshot=new_src,
                content=new_content,
                price_snapshot=row["price_snapshot_json"],
                fulfillment_snapshot=row["fulfillment_snapshot_json"],
                gtin_evidence_ids=list(row["gtin_evidence_ids_json"] or []),
                payload=new_payload,
                actor="script:fix_drip_webp_images",
            )
            qc = record_operation_qc(
                conn,
                account=args.account,
                operation_id=row["operation_id"],
                expected_version=int(row["op_version"]) + 1,
                actor="script:fix_drip_webp_images",
                approved_evidence_types=config.gtin_approved_evidence_types,
            )
            if qc["outcome"] != "PASSED_AUTO":
                raise RuntimeError(f"QC failed for operation {row['operation_id']}: {qc}")
            snap = conn.execute(
                text(
                    "SELECT id, payload_hash FROM operation_revisions "
                    "WHERE operation_id = :op AND account = :account AND revision_number = :rev"
                ),
                {"op": row["operation_id"], "account": args.account, "rev": rev_res["revisionNumber"]},
            ).mappings().one()
            conn.execute(
                text(
                    "UPDATE background_jobs SET state='CANCELLED', completed_at=:now, updated_at=:now "
                    "WHERE account=:account AND data_scope='PRODUCTION' AND job_type='drip.release_item' "
                    "AND state IN ('PENDING','RETRY_WAIT') AND payload_json->>'itemId'=:item_id"
                ),
                {"now": now, "account": args.account, "item_id": str(row["item_id"])},
            )
            conn.execute(
                text(
                    "UPDATE restart_items SET status='PREPARING', version=version+1 "
                    "WHERE id=:item_id AND account=:account AND data_scope='PRODUCTION' AND status='SCHEDULED'"
                ),
                {"item_id": row["item_id"], "account": args.account},
            )
            updated_item = conn.execute(
                text(
                    "UPDATE restart_items "
                    "SET revision_id=:rev_id, qc_result_id=:qc_id, payload_hash=:hash, status='SCHEDULED', version=version+1 "
                    "WHERE id=:item_id AND account=:account AND data_scope='PRODUCTION' RETURNING *"
                ),
                {
                    "rev_id": snap["id"],
                    "qc_id": qc["id"],
                    "hash": snap["payload_hash"],
                    "item_id": row["item_id"],
                    "account": args.account,
                },
            ).mappings().one()
            _enqueue_release(
                conn,
                batch={
                    "id": row["batch_id"],
                    "account": args.account,
                    "schedule_generation": row["schedule_generation"],
                },
                item=updated_item,
                now=now,
            )
            fixed_scheduled += 1
    print(f"Scheduled items repaired: {fixed_scheduled}, skipped: {skipped_scheduled}")

    if args.republish_restricted and restricted_items:
        if config.mode is not RuntimeMode.PRODUCTION or not config.product_write_enabled:
            raise RuntimeError("OTTORESTART_MODE=PRODUCTION and product_write_enabled=true are required for --republish-restricted.")
        client = OttoMarketClient.from_environment(args.account, environment=os.environ, runtime_config=config)
        resubmitted = 0
        for row in restricted_items:
            otto_payload = deepcopy((row["payload_json"] or {}).get("ottoProductPayload") or {})
            new_media = []
            changed = False
            for asset in otto_payload.get("mediaAssets") or []:
                if not isinstance(asset, dict):
                    continue
                loc = str(asset.get("location") or "").strip()
                norm = converted_map.get(loc)
                if norm and norm.get("normalizedUrl"):
                    loc = str(norm["normalizedUrl"])
                    changed = True
                new_media.append({**asset, "location": loc})
            if not changed:
                continue
            otto_payload["mediaAssets"] = new_media
            client.submit_product_payload(
                otto_payload,
                expected_sku=str(row["target_sku"]),
                expected_ean=str(row["new_ean"]),
            )
            with engine.begin() as conn:
                conn.execute(
                    text(
                        "UPDATE restart_items SET status='AWAITING_ONLINE', last_error_code=NULL, "
                        "preparation_errors_json='[]'::jsonb, version=version+1 "
                        "WHERE id=:item_id AND account=:account AND data_scope='PRODUCTION'"
                    ),
                    {"item_id": row["item_id"], "account": args.account},
                )
                recheck_online_confirmation(
                    conn,
                    account=args.account,
                    operation_id=row["operation_id"],
                    actor="script:fix_drip_webp_images",
                )
                _record_event(
                    conn,
                    account=args.account,
                    actor="script:fix_drip_webp_images",
                    event_type="OTTO_RESTRICTED_MEDIA_RESUBMITTED",
                    entity_type="RESTART_OPERATION",
                    entity_id=row["operation_id"],
                    summary="Resubmitted product mediaAssets with converted JPEG URLs to resolve OTTO 300011 WEBP restriction",
                    metadata={"itemId": row["item_id"], "targetSku": row["target_sku"]},
                )
            resubmitted += 1
        print(f"Restricted items resubmitted to OTTO: {resubmitted}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())

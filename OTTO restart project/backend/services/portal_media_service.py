"""OTTO Partner Connect portal media normalization, validation, and persistence."""

from __future__ import annotations

import base64
import csv
from datetime import datetime, timezone
import hashlib
import io
from io import StringIO
import json
from pathlib import Path
import re
from typing import Any, Mapping, Sequence
from urllib.parse import urlsplit
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.engine import Connection

from services.image_processor import (
    MAX_IMAGE_BYTES,
    PUBLIC_MEDIA_FILENAME_RE,
    PUBLIC_MEDIA_SUBPATH,
    ImageNormalizationError,
    _pillow,
    _write_bytes_atomically,
    build_upscaled_filename,
    ensure_image_min_dimensions,
)
from services.operation_service import _record_event

PORTAL_MEDIA_SYSTEM = "OTTO_PARTNER_CONNECT"
PORTAL_MEDIA_METHOD = "PORTAL_PRODUCT_ASSETS"
PORTAL_MEDIA_RESOURCE = "portal-asset"
PORTAL_MEDIA_SOURCE_REF = f"{PORTAL_MEDIA_SYSTEM}:{PORTAL_MEDIA_RESOURCE}"
PORTAL_MEDIA_HOSTS = frozenset({"i.otto.de"})
ACCOUNT_BRAND_IDS: dict[str, str] = {
    "JV": "UO4EGHSX",
    "XL": "6HMOZBOU",
}

_SAFE_ASSET_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{5,127}$")
_SAFE_STATUSES = frozenset({"ASSET_FOUND", "FOUND", "NOT_FOUND", "NOT_FOUND_FIRST_PAGE", "NO_IMAGES", "NO_ASSET_ID", "ERROR"})
_DATA_URL_RE = re.compile(r"^data:image/(?:jpeg|jpg|png|webp|gif);base64,([A-Za-z0-9+/=\s]+)$", re.IGNORECASE)
MAX_PORTAL_GALLERY_ITEMS = 10
MAX_PORTAL_DATA_URL_ITEMS_PER_REQUEST = 50


class PortalMediaError(RuntimeError):
    def __init__(self, code: str, message: str, *, status_code: int = 422) -> None:
        self.code = code
        self.status_code = status_code
        super().__init__(message)


def _json_object(value: Any) -> dict[str, Any]:
    if isinstance(value, Mapping):
        return dict(value)
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except (TypeError, ValueError, json.JSONDecodeError):
            return {}
        return dict(parsed) if isinstance(parsed, Mapping) else {}
    return {}


def _is_hosted_restart_media_url(raw_url: str) -> str | None:
    """Return the validated media filename if raw_url is our own HTTPS /restart/media/upscaled_*.jpg URL."""
    parsed = urlsplit(raw_url)
    if (
        parsed.scheme != "https"
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.port not in (None, 443)
        or not parsed.path.startswith(f"{PUBLIC_MEDIA_SUBPATH}/")
    ):
        return None
    filename = parsed.path[len(f"{PUBLIC_MEDIA_SUBPATH}/"):]
    if PUBLIC_MEDIA_FILENAME_RE.fullmatch(filename):
        return filename
    return None


def store_uploaded_portal_image(
    *,
    account: str,
    asset_key: str,
    data_url: str,
    public_base_url: str,
    storage_dir: str | Path,
) -> tuple[str, str]:
    """Decode, validate, normalize, and store a browser-uploaded portal image under /restart/media/."""
    acc = str(account or "").strip().upper()
    if acc not in ACCOUNT_BRAND_IDS:
        raise PortalMediaError("INVALID_ACCOUNT", "Account must be JV or XL.")
    base = str(public_base_url or "").strip().rstrip("/")
    parsed_base = urlsplit(base)
    if parsed_base.scheme != "https" or not parsed_base.hostname:
        raise PortalMediaError(
            "PORTAL_MEDIA_PUBLIC_BASE_URL_REQUIRED",
            "OTTORESTART_PUBLIC_BASE_URL must be configured to host uploaded portal images.",
            status_code=503,
        )
    match = _DATA_URL_RE.fullmatch(str(data_url or "").strip())
    if not match:
        raise PortalMediaError("PORTAL_MEDIA_IMAGE_DATA_INVALID", "Uploaded portal image must be a base64 image data URL.")
    try:
        raw_bytes = base64.b64decode(match.group(1), validate=True)
    except ValueError:
        raise PortalMediaError("PORTAL_MEDIA_IMAGE_DATA_INVALID", "Uploaded portal image base64 payload is malformed.") from None
    if not raw_bytes or len(raw_bytes) > MAX_IMAGE_BYTES:
        raise PortalMediaError("PORTAL_MEDIA_IMAGE_TOO_LARGE", "Uploaded portal image is empty or exceeds size limit.")

    image_cls, _image_ops, unidentified_error = _pillow()
    try:
        with image_cls.open(io.BytesIO(raw_bytes)) as opened:
            opened.load()
            processed, _upscaled, _orig_size = ensure_image_min_dimensions(opened)
            buf = io.BytesIO()
            processed.convert("RGB").save(buf, format="JPEG", quality=90, optimize=True)
            jpeg_bytes = buf.getvalue()
    except ImageNormalizationError as error:
        raise PortalMediaError(error.code, str(error)) from None
    except (unidentified_error, OSError, ValueError, image_cls.DecompressionBombError) as error:
        raise PortalMediaError("PORTAL_MEDIA_IMAGE_UNREADABLE", "Uploaded portal image could not be decoded.") from error

    sha256 = hashlib.sha256(jpeg_bytes).hexdigest()
    source_key = f"portal:{acc}:{str(asset_key or sha256).strip()}"
    filename = build_upscaled_filename(acc, source_key, sha256)
    _write_bytes_atomically(Path(storage_dir) / filename, jpeg_bytes)
    hosted_url = f"https://{parsed_base.netloc}{PUBLIC_MEDIA_SUBPATH}/{filename}"
    safe_asset_id = str(asset_key or "").strip()
    if not _SAFE_ASSET_ID.fullmatch(safe_asset_id):
        safe_asset_id = filename[:-4]
    return safe_asset_id, hosted_url


def canonical_portal_image_url(*, asset_id: str | None = None, url: str | None = None) -> tuple[str, str]:
    """Validate an OTTO CDN asset ID, i.otto.de URL, or hosted /restart/media/ URL."""
    raw_url = str(url or "").strip()
    raw_asset = str(asset_id or "").strip()
    hosted_filename = _is_hosted_restart_media_url(raw_url) if raw_url else None
    if hosted_filename:
        resolved_id = raw_asset if _SAFE_ASSET_ID.fullmatch(raw_asset) else hosted_filename[:-4]
        return resolved_id, raw_url

    if raw_url:
        parsed = urlsplit(raw_url)
        host = (parsed.hostname or "").strip().casefold()
        if (
            parsed.scheme == "https"
            and host in PORTAL_MEDIA_HOSTS
            and not parsed.username
            and not parsed.password
            and parsed.port in (None, 443)
            and parsed.path.startswith("/i/otto/")
        ):
            extracted = parsed.path[len("/i/otto/"):].strip("/")
            if _SAFE_ASSET_ID.fullmatch(extracted):
                return extracted, f"https://i.otto.de/i/otto/{extracted}"

    if raw_asset:
        if not _SAFE_ASSET_ID.fullmatch(raw_asset):
            raise PortalMediaError("PORTAL_MEDIA_ASSET_ID_INVALID", "OTTO assetId has an unsupported format.")
        return raw_asset, f"https://i.otto.de/i/otto/{raw_asset}"

    if not raw_url:
        raise PortalMediaError("PORTAL_MEDIA_URL_REQUIRED", "An assetId or https://i.otto.de/i/otto/ URL is required.")
    raise PortalMediaError("PORTAL_MEDIA_URL_INVALID", "Portal image URL must point to https://i.otto.de/i/otto/.")


def portal_gallery_urls_from_attributes(attributes_json: Any) -> list[dict[str, Any]]:
    """Read validated portalMediaGallery entries from source_products.attributes_json."""
    root = _json_object(attributes_json)
    raw = root.get("portalMediaGallery")
    if not isinstance(raw, list):
        return []
    entries: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    for index, item in enumerate(raw):
        if not isinstance(item, Mapping):
            continue
        try:
            asset_id, canonical_url = canonical_portal_image_url(
                asset_id=item.get("assetId"),
                url=item.get("url"),
            )
        except PortalMediaError:
            continue
        if canonical_url in seen_urls:
            continue
        seen_urls.add(canonical_url)
        pos = item.get("position")
        entries.append({
            "position": pos if isinstance(pos, int) and not isinstance(pos, bool) and pos >= 0 else index,
            "assetId": asset_id,
            "filename": str(item.get("filename") or item.get("fileName") or "").strip()[:260] or None,
            "url": canonical_url,
            "productUuid": str(item.get("productUuid") or "").strip()[:80] or None,
        })
        if len(entries) == MAX_PORTAL_GALLERY_ITEMS:
            break
    entries.sort(key=lambda entry: entry["position"])
    return entries


def _has_direct_otto_location(attributes_json: Any) -> bool:
    root = _json_object(attributes_json)
    product = root.get("ottoProductData")
    if not isinstance(product, Mapping):
        return False
    media = product.get("mediaAssets")
    if not isinstance(media, list):
        return False
    for asset in media:
        if not isinstance(asset, Mapping):
            continue
        candidate = asset.get("location") or asset.get("url") or asset.get("imageUrl") or asset.get("href")
        if isinstance(candidate, str) and candidate.strip().startswith("https://"):
            return True
    return False


def _media_filenames(attributes_json: Any) -> list[str]:
    root = _json_object(attributes_json)
    product = root.get("ottoProductData")
    if not isinstance(product, Mapping):
        return []
    media = product.get("mediaAssets")
    if not isinstance(media, list):
        return []
    names: list[str] = []
    for asset in media:
        if isinstance(asset, Mapping):
            fn = asset.get("filename") or asset.get("fileName")
            if isinstance(fn, str) and fn.strip():
                names.append(fn.strip()[:260])
    return names


def list_missing_portal_media(
    conn: Connection,
    *,
    account: str,
    include_resolved: bool = False,
    source_type: str | None = "OTTO_DIRECT",
    limit: int = 200,
    candidate_ids: list[str] | None = None,
    eans: list[str] | None = None,
) -> dict[str, Any]:
    """List account-scoped products missing usable image URLs so Partner Connect assets can be synced."""
    acc = str(account or "").strip().upper()
    if acc not in ACCOUNT_BRAND_IDS:
        raise PortalMediaError("INVALID_ACCOUNT", "Account must be JV or XL.")
    bounded_limit = max(1, min(int(limit), 500))

    target_candidate_ids = [str(v).strip() for v in (candidate_ids or []) if str(v).strip()][:200]
    target_eans = [str(v).strip() for v in (eans or []) if str(v).strip()][:200]
    has_targets = bool(target_candidate_ids or target_eans)

    conditions = [
        "sp.account = :account",
        "sp.data_scope = 'PRODUCTION'",
    ]
    if not (has_targets and include_resolved):
        conditions.append("COALESCE(sp.image_url, '') = ''")
    params: dict[str, Any] = {"account": acc, "limit": bounded_limit}
    if source_type:
        normalized_source = str(source_type).strip().upper()
        if normalized_source not in {"AFTERCOOL", "AFTERBUY", "OTTO_DIRECT"}:
            raise PortalMediaError("INVALID_SOURCE_TYPE", "Unsupported sourceType filter.")
        conditions.append("sp.source_type = :source_type")
        params["source_type"] = normalized_source
    if not include_resolved:
        conditions.append(
            "COALESCE(sp.attributes_json->'portalMediaLookup'->>'status', '') NOT IN ('NOT_FOUND', 'NO_IMAGES')"
        )
    if has_targets:
        target_clauses: list[str] = []
        if target_candidate_ids:
            target_clauses.append("ce.id::text = ANY(:target_candidate_ids)")
            params["target_candidate_ids"] = target_candidate_ids
        if target_eans:
            target_clauses.append(
                "(ce.confirmed_ean = ANY(:target_eans) OR sp.aftercool_ean = ANY(:target_eans) OR ce.observed_sku = ANY(:target_eans))"
            )
            params["target_eans"] = target_eans
        conditions.append(f"({' OR '.join(target_clauses)})")

    count_params = {k: v for k, v in params.items() if k != "limit"}
    if has_targets:
        remaining_count = int(
            conn.execute(
                text(
                    "SELECT COUNT(*) FROM source_products sp "
                    "LEFT JOIN LATERAL ("
                    "  SELECT c.id, c.observed_sku, c.confirmed_ean FROM candidate_episodes c "
                    "  WHERE c.source_product_id = sp.id AND c.account = sp.account AND c.data_scope = 'PRODUCTION' "
                    "  ORDER BY (c.episode_state = 'OPEN') DESC, c.updated_at DESC LIMIT 1"
                    ") ce ON TRUE "
                    f"WHERE {' AND '.join(conditions)}"
                ),
                count_params,
            ).scalar_one()
        )
    else:
        remaining_count = int(
            conn.execute(
                text(f"SELECT COUNT(*) FROM source_products sp WHERE {' AND '.join(conditions)}"),
                count_params,
            ).scalar_one()
        )

    rows = conn.execute(
        text(
            "SELECT sp.id::text AS source_product_id, sp.account, sp.source_type, sp.aftercool_sku, "
            "sp.aftercool_ean, sp.original_title, sp.attributes_json, "
            "ce.id::text AS candidate_episode_id, ce.observed_sku, ce.confirmed_ean "
            "FROM source_products sp "
            "LEFT JOIN LATERAL ("
            "  SELECT c.id, c.observed_sku, c.confirmed_ean FROM candidate_episodes c "
            "  WHERE c.source_product_id = sp.id AND c.account = sp.account AND c.data_scope = 'PRODUCTION' "
            "  ORDER BY (c.episode_state = 'OPEN') DESC, c.updated_at DESC LIMIT 1"
            ") ce ON TRUE "
            f"WHERE {' AND '.join(conditions)} "
            "ORDER BY sp.updated_at DESC, sp.id LIMIT :limit"
        ),
        params,
    ).mappings().all()

    items: list[dict[str, Any]] = []
    for row in rows:
        if not (has_targets and include_resolved) and _has_direct_otto_location(row["attributes_json"]):
            continue
        attrs = _json_object(row["attributes_json"])
        lookup = _json_object(attrs.get("portalMediaLookup"))
        gallery = portal_gallery_urls_from_attributes(attrs)
        sku = str(row["observed_sku"] or row["aftercool_sku"] or row["aftercool_ean"] or "").strip()
        ean = str(row["confirmed_ean"] or row["aftercool_ean"] or sku).strip()
        if not sku and not ean:
            continue
        items.append({
            "sourceProductId": row["source_product_id"],
            "candidateEpisodeId": row["candidate_episode_id"],
            "account": row["account"],
            "sourceType": row["source_type"],
            "sku": sku or ean,
            "ean": ean or sku,
            "title": row["original_title"],
            "expectedBrandId": ACCOUNT_BRAND_IDS[acc],
            "filenames": _media_filenames(attrs),
            "lookupStatus": lookup.get("status"),
            "existingGalleryCount": len(gallery),
        })

    return {
        "account": acc,
        "expectedBrandId": ACCOUNT_BRAND_IDS[acc],
        "items": items,
        "total": len(items),
        "remainingCount": remaining_count,
    }


def parse_portal_media_csv(csv_text: str) -> list[dict[str, Any]]:
    """Parse rows exported from the OTTO Partner Connect browser script into portal-assets items."""
    text_body = str(csv_text or "").lstrip("\ufeff").strip()
    if not text_body:
        raise PortalMediaError("PORTAL_MEDIA_CSV_EMPTY", "CSV content is empty.")
    reader = csv.DictReader(StringIO(text_body))
    if not reader.fieldnames or not any(f.strip().lower() in {"ean", "sku"} for f in reader.fieldnames):
        raise PortalMediaError("PORTAL_MEDIA_CSV_INVALID", "CSV must contain ean/sku and url/assetId columns.")
    grouped: dict[str, dict[str, Any]] = {}
    for row in reader:
        norm_row = {str(k or "").strip().lower(): str(v or "").strip() for k, v in row.items()}
        code = norm_row.get("sku") or norm_row.get("ean") or ""
        if not code:
            continue
        bucket = grouped.setdefault(code, {
            "sku": code,
            "ean": norm_row.get("ean") or code,
            "productUuid": norm_row.get("productuuid") or None,
            "brandId": norm_row.get("brandid") or None,
            "status": norm_row.get("status") or None,
            "assets": [],
        })
        asset_id = norm_row.get("assetid") or ""
        url = norm_row.get("url") or norm_row.get("originalurl") or ""
        if asset_id or url:
            pos_raw = norm_row.get("position") or ""
            try:
                position = max(0, int(pos_raw)) if pos_raw else len(bucket["assets"])
            except ValueError:
                position = len(bucket["assets"])
            bucket["assets"].append({
                "position": position,
                "assetId": asset_id or None,
                "filename": norm_row.get("filename") or None,
                "url": url or None,
            })
    return list(grouped.values())


def save_portal_media_assets(
    conn: Connection,
    *,
    account: str,
    items: Sequence[Mapping[str, Any]],
    actor: str,
    overwrite: bool = False,
    public_base_url: str = "",
    storage_dir: str | Path = "",
) -> dict[str, Any]:
    """Persist validated OTTO Partner Connect asset URLs onto account-scoped source_products."""
    acc = str(account or "").strip().upper()
    if acc not in ACCOUNT_BRAND_IDS:
        raise PortalMediaError("INVALID_ACCOUNT", "Account must be JV or XL.")
    if not isinstance(actor, str) or not actor.strip():
        raise PortalMediaError("ACTOR_REQUIRED", "An authenticated operator is required.", status_code=403)
    if not isinstance(items, Sequence) or not items:
        raise PortalMediaError("PORTAL_MEDIA_ITEMS_REQUIRED", "At least one item is required.")
    if len(items) > 500:
        raise PortalMediaError("PORTAL_MEDIA_BATCH_TOO_LARGE", "At most 500 items may be saved per request.")

    data_url_item_count = sum(
        1
        for item in items
        if isinstance(item, Mapping)
        and isinstance(item.get("assets"), Sequence)
        and any(
            isinstance(asset, Mapping) and str(asset.get("imageDataUrl") or "").strip()
            for asset in item.get("assets") or ()
        )
    )
    if data_url_item_count > MAX_PORTAL_DATA_URL_ITEMS_PER_REQUEST:
        raise PortalMediaError(
            "PORTAL_MEDIA_UPLOAD_BATCH_TOO_LARGE",
            f"At most {MAX_PORTAL_DATA_URL_ITEMS_PER_REQUEST} items with uploaded image data may be saved per request.",
        )

    expected_brand = ACCOUNT_BRAND_IDS[acc]
    now_iso = datetime.now(timezone.utc).isoformat()
    actor_clean = actor.strip()[:200]
    updated_count = 0
    saved_assets_count = 0
    error_count = 0
    results: list[dict[str, Any]] = []

    # Sort deterministically by identifier to avoid FOR UPDATE deadlocks across concurrent imports.
    ordered_items = sorted(
        (item for item in items if isinstance(item, Mapping)),
        key=lambda entry: (
            str(entry.get("sku") or entry.get("ean") or "").strip(),
            str(entry.get("ean") or entry.get("sku") or "").strip(),
        ),
    )

    for item in ordered_items:
        sku = str(item.get("sku") or item.get("ean") or "").strip()
        ean = str(item.get("ean") or item.get("sku") or "").strip()
        if not sku and not ean:
            results.append({"sku": "", "status": "INVALID_IDENTIFIER"})
            continue

        supplied_brand = str(item.get("brandId") or "").strip()
        if supplied_brand and supplied_brand != expected_brand:
            raise PortalMediaError(
                "BRAND_ACCOUNT_MISMATCH",
                f"Portal brandId '{supplied_brand}' does not belong to account {acc} ({expected_brand}).",
                status_code=409,
            )

        created_files: list[Path] = []
        try:
            with conn.begin_nested():
                row = conn.execute(
                    text(
                        "SELECT sp.id, sp.image_url, sp.attributes_json "
                        "FROM source_products sp "
                        "WHERE sp.account = :account AND sp.data_scope = 'PRODUCTION' "
                        "  AND (sp.aftercool_sku IN (:sku, :ean) "
                        "       OR sp.aftercool_ean IN (:sku, :ean) "
                        "       OR EXISTS ("
                        "         SELECT 1 FROM candidate_episodes ce "
                        "         WHERE ce.source_product_id = sp.id AND ce.account = sp.account "
                        "           AND ce.data_scope = 'PRODUCTION' "
                        "           AND (ce.observed_sku IN (:sku, :ean) OR ce.confirmed_ean IN (:sku, :ean))"
                        "       )) "
                        "ORDER BY sp.updated_at DESC, sp.id LIMIT 1 FOR UPDATE OF sp"
                    ),
                    {"account": acc, "sku": sku or ean, "ean": ean or sku},
                ).mappings().first()
                if row is None:
                    results.append({"sku": sku or ean, "status": "NOT_MATCHED_IN_ACCOUNT"})
                    continue

                product_uuid = str(item.get("productUuid") or "").strip()[:80] or None
                raw_assets = item.get("assets") if isinstance(item.get("assets"), Sequence) else []
                attrs = _json_object(row["attributes_json"])

                parsed_gallery: list[dict[str, Any]] = []
                seen_urls: set[str] = set()
                indexed_assets: list[tuple[int, int, Mapping[str, Any]]] = []
                for idx, asset in enumerate(raw_assets):
                    if not isinstance(asset, Mapping):
                        continue
                    pos = asset.get("position")
                    sort_pos = pos if isinstance(pos, int) and not isinstance(pos, bool) and pos >= 0 else idx
                    indexed_assets.append((sort_pos, idx, asset))
                indexed_assets.sort(key=lambda triple: (triple[0], triple[1]))

                for pos, _idx, asset in indexed_assets:
                    raw_data_url = str(asset.get("imageDataUrl") or "").strip()
                    if raw_data_url:
                        asset_id, canonical_url = store_uploaded_portal_image(
                            account=acc,
                            asset_key=str(asset.get("assetId") or asset.get("filename") or f"{sku or ean}:{pos}"),
                            data_url=raw_data_url,
                            public_base_url=public_base_url,
                            storage_dir=storage_dir,
                        )
                        hosted_name = _is_hosted_restart_media_url(canonical_url)
                        if hosted_name and storage_dir:
                            created_files.append(Path(storage_dir) / hosted_name)
                    else:
                        asset_id, canonical_url = canonical_portal_image_url(
                            asset_id=asset.get("assetId"),
                            url=asset.get("url") or asset.get("originalUrl"),
                        )
                    if canonical_url in seen_urls:
                        continue
                    seen_urls.add(canonical_url)
                    parsed_gallery.append({
                        "position": pos,
                        "assetId": asset_id,
                        "filename": str(asset.get("filename") or asset.get("fileName") or "").strip()[:260] or None,
                        "url": canonical_url,
                        "productUuid": product_uuid,
                        "capturedAt": now_iso,
                        "capturedBy": actor_clean,
                    })
                    if len(parsed_gallery) == MAX_PORTAL_GALLERY_ITEMS:
                        break

                source_id = str(row["id"])
                if parsed_gallery:
                    attrs["portalMediaGallery"] = parsed_gallery
                    attrs["portalMediaLookup"] = {
                        "status": "FOUND",
                        "count": len(parsed_gallery),
                        "productUuid": product_uuid,
                        "brandId": supplied_brand or expected_brand,
                        "checkedAt": now_iso,
                        "checkedBy": actor_clean,
                    }
                    next_hero = parsed_gallery[0]["url"] if (overwrite or not str(row["image_url"] or "").strip()) else row["image_url"]
                    conn.execute(
                        text(
                            "UPDATE source_products SET image_url = :image_url, attributes_json = CAST(:attrs AS jsonb), "
                            "updated_at = CURRENT_TIMESTAMP WHERE id = :id AND account = :account AND data_scope = 'PRODUCTION'"
                        ),
                        {
                            "image_url": next_hero,
                            "attrs": json.dumps(attrs, ensure_ascii=False, separators=(",", ":")),
                            "id": source_id,
                            "account": acc,
                        },
                    )
                    _record_event(
                        conn,
                        account=acc,
                        actor=actor_clean,
                        event_type="PORTAL_MEDIA_IMPORTED",
                        entity_type="SOURCE_PRODUCT",
                        entity_id=source_id,
                        summary=f"Imported {len(parsed_gallery)} OTTO Partner Connect image URL(s) for {sku or ean}",
                        metadata={
                            "sku": sku or ean,
                            "ean": ean or sku,
                            "productUuid": product_uuid,
                            "count": len(parsed_gallery),
                            "heroUrl": next_hero,
                        },
                    )
                    updated_count += 1
                    saved_assets_count += len(parsed_gallery)
                    results.append({
                        "sourceProductId": source_id,
                        "sku": sku or ean,
                        "status": "SAVED",
                        "assetCount": len(parsed_gallery),
                        "heroUrl": next_hero,
                    })
                else:
                    raw_status = str(item.get("status") or "NO_IMAGES").strip().upper()
                    lookup_status = raw_status if raw_status in _SAFE_STATUSES else "ERROR"
                    attrs["portalMediaLookup"] = {
                        "status": lookup_status,
                        "count": 0,
                        "productUuid": product_uuid,
                        "error": str(item.get("error") or "").strip()[:300] or None,
                        "checkedAt": now_iso,
                        "checkedBy": actor_clean,
                    }
                    conn.execute(
                        text(
                            "UPDATE source_products SET attributes_json = CAST(:attrs AS jsonb), "
                            "updated_at = CURRENT_TIMESTAMP WHERE id = :id AND account = :account AND data_scope = 'PRODUCTION'"
                        ),
                        {
                            "attrs": json.dumps(attrs, ensure_ascii=False, separators=(",", ":")),
                            "id": source_id,
                            "account": acc,
                        },
                    )
                    results.append({
                        "sourceProductId": source_id,
                        "sku": sku or ean,
                        "status": lookup_status,
                        "assetCount": 0,
                    })
        except PortalMediaError as error:
            for orphan in created_files:
                try:
                    orphan.unlink(missing_ok=True)
                except OSError:
                    pass
            error_count += 1
            results.append({
                "sku": sku or ean,
                "status": "ERROR",
                "errorCode": error.code,
                "error": str(error),
                "assetCount": 0,
            })

    return {
        "account": acc,
        "updatedCount": updated_count,
        "savedAssetsCount": saved_assets_count,
        "errorCount": error_count,
        "results": results,
    }

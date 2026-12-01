"""Evidence-bound source snapshots and account pricing for Restart drafts.

This module consumes already fetched adapter responses. It has no network
access; the HTTP layer is responsible for obtaining the account-scoped GET
snapshots and this service revalidates their identities before persistence.
"""

from __future__ import annotations

import json
import re
import hashlib
from html import unescape
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any, Iterable, Mapping
from urllib.parse import quote, urlsplit, urlunsplit
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.engine import Connection

from services.ean_pool_service import EanPoolError, reserve_ean_for_operation
from services.fulfillment_defaults import (
    classify_product_origin,
    default_fulfillment_reference,
    resolve_target_fulfillment,
)
from services.compliance_defaults import COMPLIANCE_REFERENCE, product_safety_compliance
from services.gtin_service import validate_gtin_eligibility
from services.operation_service import OperationError, append_operation_revision
from services.title_policy import PreparedTitleError, normalize_title_whitespace, prepare_title

_DISCOUNT_CENTS = {"JV": 1000, "XL": 2000}
_UVP_FORMULA = "OTTOFLOW_TIERED_49_99_V1"
_MAX_OTTO_DESCRIPTION_LENGTH = 2000
_TRUSTED_HTTPS_UPGRADE_HOSTS = frozenset({
    "varvara.de",
    "www.varvara.de",
    "jvfurniture.eu",
    "www.jvfurniture.eu",
    "handelshop24.com",
    "www.handelshop24.com",
    "jvmoebel.de",
    "www.jvmoebel.de",
})
# Preparation stays closed until an exact, schema-validated OTTO target DTO
# can be built from verified source and operator-reviewed content.
TARGET_PAYLOAD_BUILDER_READY = True


def _truncate_description(text_value: str, max_chars: int = _MAX_OTTO_DESCRIPTION_LENGTH) -> str:
    cleaned = " ".join(str(text_value or "").split())
    if len(cleaned) <= max_chars:
        return cleaned
    cut = cleaned[:max_chars].rsplit(" ", 1)[0].strip()
    return cut if len(cut) >= max_chars // 2 else cleaned[:max_chars].strip()


def canonicalize_remote_image_url(raw_url: Any) -> str | None:
    """Normalize a remote image URL to an RFC 3986 percent-encoded HTTPS URL."""
    if not isinstance(raw_url, str):
        return None
    cleaned = raw_url.strip()
    if not cleaned or any(ord(ch) < 32 or ord(ch) == 127 for ch in cleaned):
        return None
    parsed = urlsplit(cleaned)
    hostname = (parsed.hostname or "").strip().casefold()
    scheme = parsed.scheme.casefold()
    if scheme == "http" and hostname in _TRUSTED_HTTPS_UPGRADE_HOSTS:
        scheme = "https"
    if scheme != "https" or not hostname or parsed.username or parsed.password:
        return None
    encoded_path = quote(parsed.path, safe="/:@!$&'()*+,;=-._~%")
    encoded_query = quote(parsed.query, safe="=&/:@!$'()*+,;?-._~%")
    return urlunsplit((scheme, parsed.netloc, encoded_path, encoded_query, ""))


class PreparationError(RuntimeError):
    def __init__(self, code: str, message: str, details: dict[str, Any] | None = None):
        self.code = code
        self.details = details or {}
        super().__init__(message)


def target_barcode_identity(*, account: str, source_sku: str, barcode: str) -> dict[str, str]:
    """Build the user-approved target rule: EAN = OTTO SKU = productReference."""
    if account not in _DISCOUNT_CENTS:
        raise PreparationError("INVALID_ACCOUNT", "Account must be JV or XL.")
    if not isinstance(barcode, str) or not re.fullmatch(r"[0-9]{13}", barcode):
        raise PreparationError("INVALID_EAN", "The assigned barcode must contain exactly 13 ASCII digits.")
    if not isinstance(source_sku, str) or not source_sku.strip():
        raise PreparationError("SOURCE_IDENTITY_UNVERIFIED", "The observed source SKU is required.")
    return {
        "account": account,
        "sourceSku": source_sku,
        "targetSku": barcode,
        "newEan": barcode,
        "productReference": barcode,
    }


def _standard_price_cents(account: str, response: Mapping[str, Any] | None) -> tuple[int | None, str | None]:
    if account not in _DISCOUNT_CENTS:
        raise PreparationError("INVALID_ACCOUNT", "Account must be JV or XL.")
    if not isinstance(response, Mapping):
        return None, None
    standard = response.get("standardPrice")
    if not isinstance(standard, Mapping):
        return None, None
    raw_amount = standard.get("amount")
    currency = standard.get("currency")
    if isinstance(raw_amount, bool) or raw_amount is None:
        return None, None
    if not isinstance(currency, str) or currency.strip().upper() != "EUR":
        raise PreparationError("STANDARD_PRICE_CURRENCY_UNSUPPORTED", "Only a confirmed EUR standardPrice is supported.")
    try:
        amount = Decimal(str(raw_amount).strip())
    except (InvalidOperation, ValueError, AttributeError):
        raise PreparationError("STANDARD_PRICE_INVALID", "OTTO standardPrice.amount is not a valid decimal.") from None
    if not amount.is_finite() or amount < 0:
        raise PreparationError("STANDARD_PRICE_INVALID", "OTTO standardPrice.amount must be non-negative and finite.")
    if amount == 0:
        return None, None

    original_cents = int((amount * Decimal(100)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    return original_cents, format(amount, "f")


def calculate_uvp_cents(standard_price_cents: int) -> int:
    """Mirror OttoFlow's tiered UVP/MSRP rule, using integer cents throughout."""
    if type(standard_price_cents) is not int:
        raise PreparationError("STANDARD_PRICE_INVALID", "The price used for UVP must be integer cents.")
    if standard_price_cents <= 0:
        return 0

    standard_price = Decimal(standard_price_cents) / Decimal(100)
    if standard_price > Decimal("5000"):
        multiplier = Decimal("1.10")
    elif Decimal("2500") <= standard_price <= Decimal("4999"):
        multiplier = Decimal("1.18")
    elif Decimal("1000") <= standard_price <= Decimal("2499"):
        multiplier = Decimal("1.25")
    else:
        multiplier = Decimal("1.35")

    # OttoFlow rounds the calculated amount to the nearest X49 / X99 euro,
    # with an exact tie going to X49. Its inputs are positive, so int() is floor.
    calculated_euros = int(standard_price * multiplier)
    prefix = (calculated_euros // 100) * 100
    last_two = calculated_euros % 100
    rounded_euros = prefix + (49 if abs(last_two - 49) <= abs(last_two - 99) else 99)

    # OTTO requires MSRP/UVP to be at least the target standard price.
    if rounded_euros * 100 < standard_price_cents:
        rounded_euros = prefix + 99 if (prefix + 99) * 100 >= standard_price_cents else prefix + 149
    return rounded_euros * 100


def calculate_price_from_cents(
    account: str,
    *,
    otto_price_cents: int | None,
    source_type: str,
    aftercool_price_cents: int | None = None,
) -> dict[str, Any]:
    """Apply the single Restart source-selection, discount, and ,99 policy."""
    if account not in _DISCOUNT_CENTS:
        raise PreparationError("INVALID_ACCOUNT", "Account must be JV or XL.")
    is_aftercool = source_type in {"AFTERBUY", "AFTERCOOL"}
    if source_type not in {"AFTERBUY", "AFTERCOOL", "OTTO_DIRECT"}:
        raise PreparationError("SOURCE_TYPE_UNVERIFIED", "The source type is not supported for price calculation.")
    if otto_price_cents is not None and (type(otto_price_cents) is not int or otto_price_cents <= 0):
        raise PreparationError("STANDARD_PRICE_INVALID", "OTTO standard price must be positive cents when supplied.")
    if aftercool_price_cents is not None and (type(aftercool_price_cents) is not int or aftercool_price_cents <= 0):
        raise PreparationError("AFTERCOOL_PRICE_INVALID", "Aftercool Startpreis must be positive cents when supplied.")
    if source_type == "OTTO_DIRECT" and aftercool_price_cents is not None:
        raise PreparationError("SOURCE_TYPE_CONFLICT", "Direct OTTO pricing must not include an Aftercool price.")
    if source_type == "OTTO_DIRECT" and otto_price_cents is None:
        raise PreparationError("SOURCE_PRICE_UNAVAILABLE", "No positive OTTO standard price is available.")
    if is_aftercool and otto_price_cents is None and aftercool_price_cents is None:
        raise PreparationError("SOURCE_PRICE_UNAVAILABLE", "No positive OTTO or Aftercool source price is available.")

    if otto_price_cents is None:
        base_cents = aftercool_price_cents
        selected_source = "AFTERCOOL_START_PRICE"
    elif is_aftercool and aftercool_price_cents is not None and aftercool_price_cents > otto_price_cents:
        base_cents = aftercool_price_cents
        selected_source = "AFTERCOOL_START_PRICE"
    else:
        base_cents = otto_price_cents
        selected_source = "OTTO_STANDARD_PRICE"
    discount_cents = _DISCOUNT_CENTS[account]
    discounted_cents = base_cents - discount_cents
    if discounted_cents <= 0:
        raise PreparationError("TARGET_PRICE_NON_POSITIVE", "The agreed account discount would produce a non-positive price.")
    target_cents = (discounted_cents // 100) * 100 + 99
    uvp_cents = calculate_uvp_cents(target_cents)
    return {
        "originalPriceCents": base_cents,
        "selectedSource": selected_source,
        "discountCents": discount_cents,
        "discountedPriceCents": discounted_cents,
        "targetPriceCents": target_cents,
        "targetFractionCents": 99,
        "uvpPriceCents": uvp_cents,
        "uvpFormula": _UVP_FORMULA,
        "formula": "MAX_SOURCE_PRICE_MINUS_ACCOUNT_DISCOUNT_THEN_99",
        "source": "MAX_CONFIRMED_SOURCE_PRICE",
    }


def price_snapshot_from_sources(
    account: str,
    otto_response: Mapping[str, Any] | None,
    *,
    source_type: str,
    aftercool_price_cents: int | None = None,
) -> dict[str, Any]:
    """Use the higher confirmed source price, or the sole available price, then subtract and apply ,99."""
    otto_cents, standard_amount = _standard_price_cents(account, otto_response)
    is_aftercool = source_type in {"AFTERBUY", "AFTERCOOL"}
    calculated = calculate_price_from_cents(
        account, otto_price_cents=otto_cents, source_type=source_type,
        aftercool_price_cents=aftercool_price_cents,
    )
    return {
        "currency": "EUR",
        "standardPriceAmount": standard_amount,
        "ottoStandardPriceCents": otto_cents,
        "aftercoolStartPriceCents": aftercool_price_cents if is_aftercool else None,
        **calculated,
    }


def price_snapshot_from_standard_price(account: str, response: Mapping[str, Any]) -> dict[str, Any]:
    """Compatibility wrapper for confirmed Direct OTTO pricing."""
    return price_snapshot_from_sources(
        account, response, source_type="OTTO_DIRECT", aftercool_price_cents=None
    )


def merge_bullet_points(
    source_bullets: Any,
    attr_items: Iterable[Mapping[str, Any]] | Mapping[str, Any] | None,
    *,
    fallback_facts: Iterable[str] = (),
    max_count: int = 5,
) -> list[str]:
    """Merge existing OTTO bulletPoints with operator/AI Bullet Point 1..5 slots (max 5 total).

    Existing synced bullet points are preserved in their slots; empty slots up to ``max_count``
    are filled from ``Bullet Point 1..5``. When neither source nor edited bullet points exist,
    falls back to ``fallback_facts[:max_count]``.
    """
    cleaned_source: list[str] = []
    if isinstance(source_bullets, list):
        for item in source_bullets:
            if isinstance(item, str) and item.strip():
                cleaned = " ".join(unescape(re.sub(r"<[^>]*>", " ", item)).split())[:180].strip()
                if cleaned:
                    cleaned_source.append(cleaned)

    slot_values: dict[int, str] = {}
    if isinstance(attr_items, Mapping):
        raw_pairs = attr_items.items()
    elif attr_items is not None:
        raw_pairs = (
            (item.get("name"), item.get("value"))
            for item in attr_items
            if isinstance(item, Mapping)
        )
    else:
        raw_pairs = ()

    for raw_name, raw_val in raw_pairs:
        name = str(raw_name or "").strip().casefold()
        match = re.fullmatch(r"bullet point ([1-5])", name)
        if not match or raw_val is None:
            continue
        cleaned_val = " ".join(unescape(re.sub(r"<[^>]*>", " ", str(raw_val))).split())[:180].strip()
        if cleaned_val:
            slot_values[int(match.group(1))] = cleaned_val

    merged: list[str] = []
    seen_cf: set[str] = set()
    for idx in range(1, max_count + 1):
        candidate = slot_values.get(idx)
        if not candidate and idx - 1 < len(cleaned_source):
            candidate = cleaned_source[idx - 1]
        if candidate and candidate.casefold() not in seen_cf:
            seen_cf.add(candidate.casefold())
            merged.append(candidate)

    if not merged:
        for fact in fallback_facts:
            cleaned = " ".join(str(fact or "").split())[:180].strip()
            if cleaned and cleaned.casefold() not in seen_cf:
                seen_cf.add(cleaned.casefold())
                merged.append(cleaned)
                if len(merged) >= max_count:
                    break
    return merged[:max_count]


def manual_price_snapshot(
    manual_price_cents: int,
    *,
    otto_price_cents: int | None = None,
    aftercool_price_cents: int | None = None,
    standard_amount: str | None = None,
) -> dict[str, Any]:
    """Build a verified price snapshot for an operator-entered manual selling price."""
    if type(manual_price_cents) is not int or manual_price_cents <= 0:
        raise PreparationError("MANUAL_PRICE_INVALID", "Manual price must be a positive integer in cents.")
    uvp_cents = calculate_uvp_cents(manual_price_cents)
    return {
        "currency": "EUR",
        "standardPriceAmount": standard_amount or f"{manual_price_cents / 100:.2f}",
        "ottoStandardPriceCents": otto_price_cents,
        "aftercoolStartPriceCents": aftercool_price_cents,
        "originalPriceCents": manual_price_cents,
        "selectedSource": "OPERATOR_MANUAL_EDIT",
        "discountCents": 0,
        "discountedPriceCents": manual_price_cents,
        "targetPriceCents": manual_price_cents,
        "targetFractionCents": manual_price_cents % 100,
        "uvpPriceCents": uvp_cents,
        "uvpFormula": _UVP_FORMULA,
        "formula": "OPERATOR_MANUAL_PRICE",
        "source": "OPERATOR_MANUAL_EDIT",
    }


def _load_context(
    conn: Connection,
    *,
    account: str,
    operation_id: str,
    expected_version: int,
    lock: bool,
) -> dict[str, Any]:
    try:
        operation_id = str(UUID(operation_id))
    except (ValueError, TypeError, AttributeError):
        raise PreparationError("INVALID_OPERATION_ID", "Operation ID must be a UUID.") from None
    if account not in _DISCOUNT_CENTS:
        raise PreparationError("INVALID_ACCOUNT", "Account must be JV or XL.")
    if type(expected_version) is not int or expected_version < 1:
        raise PreparationError("INVALID_VERSION", "Expected operation version must be a positive integer.")
    suffix = " FOR UPDATE OF o, sp, ce" if lock else ""
    row = conn.execute(
        text(
            "SELECT o.id AS operation_id, o.account, o.data_scope, o.status AS operation_status, o.version, "
            "o.new_ean, o.target_sku, o.current_revision_number, o.source_product_id, o.candidate_episode_id, "
            "sp.source_type, sp.aftercool_product_id, sp.aftercool_sku, sp.aftercool_ean, sp.factory_id, "
            "sp.factory_name, sp.original_title, sp.category, sp.image_url AS catalog_image_url, "
            "sp.attributes_json AS source_attributes_json, sp.updated_at AS source_updated_at, "
            "ce.observed_sku, ce.confirmed_ean, ce.period, ce.classification, ce.episode_state "
            "FROM restart_operations o JOIN source_products sp ON sp.id=o.source_product_id "
            "AND sp.account=o.account AND sp.data_scope=o.data_scope "
            "JOIN candidate_episodes ce ON ce.id=o.candidate_episode_id AND ce.account=o.account "
            "AND ce.data_scope=o.data_scope AND ce.source_product_id=o.source_product_id "
            "WHERE o.id=:operation_id AND o.account=:account AND o.data_scope='PRODUCTION' "
            "AND sp.data_scope='PRODUCTION' AND ce.data_scope='PRODUCTION'" + suffix
        ),
        {"operation_id": operation_id, "account": account},
    ).mappings().first()
    if row is None:
        raise PreparationError("OPERATION_NOT_FOUND", "Production operation and its source candidate were not found.")
    context = dict(row)
    if int(context["version"]) != expected_version:
        raise PreparationError(
            "VERSION_CONFLICT",
            "Operation changed since it was read.",
            {"expectedVersion": expected_version, "currentVersion": int(context["version"])},
        )
    if context["operation_status"] not in {"DRAFT", "PREPARING", "NEEDS_REVIEW"}:
        raise PreparationError("OPERATION_NOT_EDITABLE", "Only an unsubmitted draft can be prepared.")
    if context["classification"] != "EXACT_CODE" or context["episode_state"] != "OPEN":
        raise PreparationError("CANDIDATE_UNVERIFIED", "Preparation requires an open, exact-code OTTO restriction.")
    if not context["observed_sku"] or not context["confirmed_ean"]:
        raise PreparationError("SOURCE_IDENTITY_UNVERIFIED", "The OTTO observation lacks a confirmed SKU or EAN.")
    if context["aftercool_ean"] and context["aftercool_ean"] != context["confirmed_ean"]:
        raise PreparationError("SOURCE_EAN_MISMATCH", "The source product and OTTO candidate EAN do not match.")
    if context["source_type"] not in {"AFTERCOOL", "AFTERBUY", "OTTO_DIRECT"}:
        raise PreparationError("SOURCE_TYPE_UNSUPPORTED", "The source type is not supported for preparation.")
    if context["source_type"] != "OTTO_DIRECT" and (
        not context["aftercool_product_id"] or not context["factory_id"]
    ):
        raise PreparationError("AFTERCOOL_IDENTITY_UNVERIFIED", "Aftercool source product and factory identity are required.")
    return context


def load_preparation_context(
    conn: Connection, *, account: str, operation_id: str, expected_version: int
) -> dict[str, Any]:
    """Read-only preflight used before the adapter GETs; no lock is held over network I/O."""
    return _load_context(
        conn,
        account=account,
        operation_id=operation_id,
        expected_version=expected_version,
        lock=False,
    )


def _validate_aftercool(context: Mapping[str, Any], account: str, result: Mapping[str, Any] | None) -> None:
    if context["source_type"] == "OTTO_DIRECT":
        if result is not None:
            raise PreparationError("SOURCE_TYPE_CONFLICT", "OTTO_DIRECT preparation must not include Aftercool data.")
        return
    if not isinstance(result, Mapping):
        raise PreparationError("AFTERCOOL_SNAPSHOT_UNVERIFIED", "A verified Aftercool snapshot is required.")
    returned_account = result.get("account")
    if not isinstance(returned_account, str) or returned_account.strip().upper() != account:
        raise PreparationError("ACCOUNT_MISMATCH", "Aftercool returned a different account.")
    if (
        result.get("status") != "FOUND"
        or result.get("found") is not True
        or result.get("verified") is not True
        or result.get("data_scope") != "PRODUCTION"
        or result.get("source_type") != "AFTERCOOL"
        or str(result.get("product_id") or result.get("aftercool_product_id") or "")
        != str(context["aftercool_product_id"])
        or str(result.get("ean") or "") != str(context["confirmed_ean"])
        or str(result.get("factory_id") or "") != str(context["factory_id"])
    ):
        raise PreparationError("AFTERCOOL_IDENTITY_MISMATCH", "Aftercool did not confirm the stored account, EAN, product, and factory identity.")


def _object(value: Any) -> dict[str, Any]:
    if isinstance(value, Mapping):
        return dict(value)
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
            return parsed if isinstance(parsed, dict) else {}
        except (TypeError, ValueError):
            return {}
    return {}


def _attribute_values(description: Mapping[str, Any]) -> dict[str, str]:
    """Normalize the source variation's OTTO attributes without dropping values."""
    raw_attributes = description.get("attributes")
    if not isinstance(raw_attributes, list):
        return {}
    result: dict[str, str] = {}
    for item in raw_attributes:
        if not isinstance(item, Mapping):
            continue
        name = str(item.get("name") or "").strip()
        raw_values = item.get("values")
        if not isinstance(raw_values, list):
            raw_values = [item.get("value")]
        values = [str(value).strip() for value in raw_values if value is not None and str(value).strip()]
        if name and values:
            # QC understands the established semicolon representation for
            # schema attributes which allow multiple values.
            result[name] = "; ".join(values)
    return result


def select_target_image_candidates(
    otto_product: Mapping[str, Any],
    *,
    source_type: str,
    aftercool: Mapping[str, Any] | None,
    otto_source_ref: str,
    aftercool_gallery: Mapping[str, Any] | None = None,
    catalog_image_url: str | None = None,
    portal_gallery: Sequence[Mapping[str, Any]] | None = None,
) -> list[tuple[str, str]]:
    """Collect up to 10 deduplicated HTTPS image URLs with provenance references."""
    from services.portal_media_service import PORTAL_MEDIA_SOURCE_REF

    raw_candidates: list[tuple[Any, str]] = []
    if catalog_image_url:
        raw_candidates.append((catalog_image_url, "OttoRestart:catalog-image"))

    gallery_urls = aftercool_gallery.get("image_urls") if isinstance(aftercool_gallery, Mapping) else None
    if isinstance(gallery_urls, list) and gallery_urls:
        raw_candidates.extend((value, "Aftercool:/api/products/by-ean") for value in gallery_urls)
    elif source_type in {"AFTERCOOL", "AFTERBUY"} and isinstance(aftercool, Mapping):
        aftercool_images = aftercool.get("image_urls")
        if isinstance(aftercool_images, list):
            raw_candidates.extend((value, "Aftercool:/api/products") for value in aftercool_images)
        raw_candidates.append((aftercool.get("image_url"), "Aftercool:/api/products"))

    if portal_gallery:
        for entry in portal_gallery:
            if isinstance(entry, Mapping):
                raw_candidates.append((entry.get("url"), PORTAL_MEDIA_SOURCE_REF))

    media = otto_product.get("mediaAssets")
    if not gallery_urls and isinstance(media, list):
        for item in media:
            if isinstance(item, Mapping):
                raw_candidates.append((
                    item.get("location") or item.get("url") or item.get("imageUrl") or item.get("href"),
                    otto_source_ref,
                ))

    selected: list[tuple[str, str]] = []
    seen: set[str] = set()
    for raw_url, source_ref in raw_candidates:
        url = canonicalize_remote_image_url(raw_url)
        if not url or url in seen:
            continue
        seen.add(url)
        selected.append((url, source_ref))
        if len(selected) == 10:
            break
    return selected


def _target_images(
    otto_product: Mapping[str, Any],
    *,
    source_type: str,
    aftercool: Mapping[str, Any] | None,
    otto_source_ref: str,
    aftercool_gallery: Mapping[str, Any] | None = None,
    catalog_image_url: str | None = None,
    portal_gallery: Sequence[Mapping[str, Any]] | None = None,
    normalized_images: Mapping[str, Mapping[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    """Build OttoFlow-compatible mediaAssets from verified HTTPS locations.

    OttoRestart's catalog thumbnail is the product's selected hero image, so
    keep it first. Then retain the verified Aftercool or OTTO Partner Connect
    gallery order. Only images below OTTO minimum dimensions are swapped for
    upscaled copies recorded under OttoRestart:upscaled-image.
    """
    from services.image_processor import IMAGE_NORMALIZER_SOURCE_REF

    selected = select_target_image_candidates(
        otto_product,
        source_type=source_type,
        aftercool=aftercool,
        otto_source_ref=otto_source_ref,
        aftercool_gallery=aftercool_gallery,
        catalog_image_url=catalog_image_url,
        portal_gallery=portal_gallery,
    )
    images: list[dict[str, Any]] = []
    media_assets: list[dict[str, str]] = []
    for url, source_ref in selected:
        final_url = url
        refs = [source_ref]
        norm = normalized_images.get(url) if isinstance(normalized_images, Mapping) else None
        if isinstance(norm, Mapping) and isinstance(norm.get("normalizedUrl"), str):
            candidate_norm = canonicalize_remote_image_url(norm["normalizedUrl"])
            if candidate_norm:
                final_url = candidate_norm
                if (
                    (norm.get("upscaled") is True or norm.get("mirrored") is True or norm.get("formatConverted") is True)
                    and IMAGE_NORMALIZER_SOURCE_REF not in refs
                ):
                    refs.append(IMAGE_NORMALIZER_SOURCE_REF)
        images.append({"url": final_url, "sourceRefs": refs})
        media_assets.append({"type": "IMAGE", "location": final_url})
    return images, media_assets


def _build_target_content(
    conn: Connection, *, context: Mapping[str, Any], account: str,
    otto_product: Mapping[str, Any], target_sku: str, price: Mapping[str, Any],
    source_ref: str, candidate_id: str, aftercool: Mapping[str, Any] | None,
    aftercool_gallery: Mapping[str, Any] | None = None,
    normalized_images: Mapping[str, Mapping[str, Any]] | None = None,
) -> tuple[dict[str, Any], dict[str, Any], list[str], dict[str, Any]]:
    """Build immutable target content/package from OTTO evidence plus operator-saved edits.

    This is a proposal snapshot only. Missing required source/package parts are
    surfaced as readiness gaps and never fabricated or silently approved.
    """
    from services.categories_repo import get_category, get_category_schema_attributes
    from services.brand_guard import is_forbidden_warranty_attribute
    from services.compliance_defaults import COMPLIANCE_REFERENCE, product_safety_compliance

    edit_row = conn.execute(text(
        "SELECT title,category,attributes_json,version,updated_by,updated_at FROM restart_product_edits "
        "WHERE account=:account AND candidate_episode_id=:candidate_id AND data_scope='PRODUCTION' FOR UPDATE"
    ), {"account": account, "candidate_id": candidate_id}).mappings().first()
    description = _object(otto_product.get("productDescription"))
    saved_attrs = _object(edit_row["attributes_json"]) if edit_row else {}
    source_title = str(context.get("original_title") or "")
    manual_title = str(edit_row["title"] or "") if edit_row else None
    title = ""
    title_preparation: dict[str, Any] = {
        "strategy": "MISSING", "sourceLength": 0, "preparedLength": 0,
        "maxCodePoints": 70,
    }
    if normalize_title_whitespace(source_title) or normalize_title_whitespace(manual_title or ""):
        try:
            selected_title = prepare_title(source_title, manual_title)
        except PreparedTitleError as error:
            raise PreparationError(
                error.code,
                str(error),
                {"sourceLength": error.length, "limit": error.limit},
            ) from None
        title = selected_title["title"]
        title_preparation = {
            "strategy": selected_title["strategy"],
            "sourceLength": selected_title["sourceLength"],
            "preparedLength": selected_title["preparedLength"],
            "maxCodePoints": 70,
        }
    category = str(edit_row["category"] if edit_row else (description.get("category") or context.get("category") or "")).strip()
    category_record = get_category(category)
    category_id = str(category_record.get("categoryId")) if category_record else ""
    category_label = str(category_record.get("name") or category).strip() if category_record else category
    schema_attrs = get_category_schema_attributes(category_id or category) if category_record else []
    schema_names = {
        str(item["name"]).strip().casefold(): str(item["name"]).strip()
        for item in schema_attrs if isinstance(item, Mapping) and str(item.get("name") or "").strip()
    }

    # Saved ProductDrawer values are explicit operator edits. Bind them to a
    # versioned audit reference in this immutable revision.
    source_refs = [source_ref]
    confirmations: list[dict[str, str]] = []
    if edit_row:
        edit_ref = f"restart_product_edits/{candidate_id}/{int(edit_row['version'])}"
        source_snapshot_ref = {"system": "OPERATOR", "method": "SAVED_PRODUCT_EDIT", "resource": edit_ref,
                               "actor": str(edit_row["updated_by"]), "version": int(edit_row["version"])}
        source_refs.append(f"OPERATOR:{edit_ref}")
        review_basis = "Operator saved this account-scoped product edit in the OttoRestart ProductDrawer."
        if title_preparation["strategy"] == "OPERATOR_EDIT":
            confirmations.append({
                "field": "title", "value": title, "sourceRef": f"OPERATOR:{edit_ref}",
                "basis": review_basis, "reviewedBy": str(edit_row["updated_by"]),
            })
        confirmations.append({
            "field": "category", "value": category_label, "sourceRef": f"OPERATOR:{edit_ref}",
            "basis": review_basis, "reviewedBy": str(edit_row["updated_by"]),
        })
    else:
        source_snapshot_ref = None

    # Category schema is the allowlist for the target revision. Existing OTTO
    # values are retained when valid; a non-empty operator value takes priority.
    attribute_values: dict[str, str] = {}
    attribute_refs: dict[str, list[str]] = {}
    filtered_attribute_names: set[str] = set()
    for raw_name, raw_value in _attribute_values(description).items():
        canonical = schema_names.get(str(raw_name).strip().casefold())
        if not canonical:
            filtered_attribute_names.add(str(raw_name).strip())
            continue
        value = str(raw_value or "").strip()
        if value and canonical not in attribute_values:
            attribute_values[canonical] = value
            attribute_refs[canonical] = [source_ref]
    # Use only explicitly structured attributes from the identity-verified
    # Aftercool row, and only to fill fields that OTTO left empty. Arbitrary
    # source columns are never treated as product attributes.
    if isinstance(aftercool, Mapping):
        aftercool_ref = "Aftercool:/api/products"
        raw_aftercool_attributes = aftercool.get("attributes")
        if isinstance(raw_aftercool_attributes, Mapping):
            aftercool_attributes = raw_aftercool_attributes.items()
        elif isinstance(raw_aftercool_attributes, list):
            aftercool_attributes = (
                (item.get("name"), item.get("value"))
                for item in raw_aftercool_attributes if isinstance(item, Mapping)
            )
        else:
            aftercool_attributes = ()
        for raw_name, raw_value in aftercool_attributes:
            canonical = schema_names.get(str(raw_name or "").strip().casefold())
            value = str(raw_value or "").strip()
            if not canonical or not value or canonical in attribute_values:
                continue
            attribute_values[canonical] = value
            attribute_refs[canonical] = [aftercool_ref]
    manual_attribute_names: set[str] = set()
    if edit_row:
        # Blank editor values never erase a verified OTTO value. Non-empty
        # operator edits win, but only when the new category schema allows them.
        for name, raw in saved_attrs.items():
            input_name = str(name).strip()
            normalized_name = schema_names.get(input_name.casefold())
            value = str(raw).strip() if raw is not None else ""
            if not input_name or not value:
                continue
            if not normalized_name:
                filtered_attribute_names.add(input_name)
                continue
            attribute_values[normalized_name] = value
            attribute_refs[normalized_name] = [f"OPERATOR:{edit_ref}"]
            manual_attribute_names.add(normalized_name)

    # OttoFlow derives the model designation from the prepared product title.
    model_name = schema_names.get('modellbezeichnung')
    if model_name and not attribute_values.get(model_name) and title:
        attribute_values[model_name] = title[:70]
        attribute_refs[model_name] = [source_ref]
    for spec in schema_attrs:
        name=spec['name']
        value=attribute_values.get(name)
        if not value:
            continue
        from services.logistics_formatter import (
            is_placeholder_attribute_value,
            normalize_schema_attribute,
            validate_numeric_attribute_value,
        )
        if is_placeholder_attribute_value(value):
            attribute_values.pop(name, None)
            continue
        if str(spec.get('type') or '').strip().upper() in {'INTEGER', 'FLOAT', 'DOUBLE', 'DECIMAL', 'NUMBER'}:
            numeric_val = validate_numeric_attribute_value(value, spec)
            if numeric_val is None:
                attribute_values.pop(name, None)
            else:
                attribute_values[name] = numeric_val
            continue
        attribute_values[name]=normalize_schema_attribute(value,spec)

    attrs: list[dict[str, Any]] = []
    for name, raw in attribute_values.items():
        value = str(raw).strip() if raw is not None else ""
        if not str(name).strip() or not value or is_forbidden_warranty_attribute(str(name)):
            continue
        item = {"name": str(name).strip(), "value": value,
                "sourceRefs": attribute_refs.get(str(name), [source_ref]),
                "origin": "MANUAL" if str(name) in manual_attribute_names else (
                    "AFTERCOOL_SOURCE" if attribute_refs.get(str(name)) == ["Aftercool:/api/products"]
                    else "OTTO_SOURCE"
                )}
        attrs.append(item)
        if str(name) in manual_attribute_names:
            confirmations.append({"field": f"attribute:{item['name']}", "value": value,
                                  "sourceRef": f"OPERATOR:{edit_ref}", "basis": review_basis,
                                  "reviewedBy": str(edit_row["updated_by"])})

    if aftercool_gallery is not None and (
        aftercool_gallery.get("verified") is not True
        or aftercool_gallery.get("data_scope") != "PRODUCTION"
        or aftercool_gallery.get("account") != account
        or aftercool_gallery.get("ean") != str(context.get("confirmed_ean") or "")
    ):
        raise PreparationError("AFTERCOOL_GALLERY_IDENTITY_MISMATCH", "Gallery must match the selected account and original EAN.")
    from services.portal_media_service import portal_gallery_urls_from_attributes
    portal_gallery = portal_gallery_urls_from_attributes(context.get("source_attributes_json"))
    images, media_assets = _target_images(
        otto_product, source_type=str(context["source_type"]), aftercool=aftercool,
        otto_source_ref=source_ref, aftercool_gallery=aftercool_gallery,
        catalog_image_url=context.get("catalog_image_url") or context.get("image_url"),
        portal_gallery=portal_gallery,
        normalized_images=normalized_images,
    )

    gaps: list[str] = []
    if not title:
        gaps.append("TITLE_MISSING")
    if not category_record:
        gaps.append("CATEGORY_SCHEMA_UNAVAILABLE")
    if not images:
        gaps.append("IMAGES_MISSING")
    if not isinstance(description.get("brandId"), str) or not description.get("brandId", "").strip():
        gaps.append("BRAND_ID_MISSING")
    from services.logistics_formatter import build_logistics
    logistics, logistics_evidence = build_logistics(otto_product, aftercool, attribute_values)
    # OttoFlow always formats product-safety data for the destination account.
    # Use the same account-scoped config rather than copying the source account's
    # compliance object to a different target context.
    compliance = product_safety_compliance(account)
    pricing = otto_product.get("pricing")
    present = {item["name"] for item in attrs}
    missing_required = [item["name"] for item in schema_attrs
                        if (item.get("required") or item.get("legal")) and item["name"] not in present]
    if missing_required:
        gaps.append("REQUIRED_ATTRIBUTES_MISSING")
    if not attrs:
        gaps.append("ATTRIBUTES_MISSING")

    # Reuse source description/bullets, but replace the target category, product
    # line, identifiers, approved edited attributes, and calculated standard price.
    source_description = description.get("description")
    if isinstance(source_description, str):
        source_description = unescape(re.sub(r"<[^>]*>", " ", source_description))
        source_description = " ".join(source_description.split())
    else:
        source_description = ""
    from services.categories_repo import BULLET_POINT_ATTR_NAMES, BULLET_POINT_ATTR_SET

    non_otto_attr_names = {"marke", "brandid", "brand id", *BULLET_POINT_ATTR_SET}
    confirmed_facts = [
        f"{item['name']}: {item['value']}" for item in attrs
        if item["name"].strip().casefold() not in non_otto_attr_names
    ]
    prepared_description = _truncate_description(source_description)
    if not prepared_description and title and confirmed_facts:
        prepared_description = _truncate_description(f"{title}. " + "; ".join(confirmed_facts[:5]))
    bullet_points = merge_bullet_points(
        description.get("bulletPoints"),
        attrs,
        fallback_facts=confirmed_facts,
        max_count=len(BULLET_POINT_ATTR_NAMES),
    )

    target_description = {
        **description,
        "category": category_label,
        "productLine": title,
        "description": prepared_description,
        "bulletPoints": bullet_points,
        "attributes": [
            {"name": item["name"],
             "values": [part.strip() for part in item["value"].split(";") if part.strip()],
             "additional": False}
            for item in attrs
            if item["name"].strip().casefold() not in non_otto_attr_names
        ],
    }
    source_pricing = _object(pricing)
    standard_price = {
        "amount": int(price["targetPriceCents"]) / 100,
        "currency": "EUR",
    }
    uvp_price = {
        "amount": int(price["uvpPriceCents"]) / 100,
        "currency": "EUR",
    }
    target_pricing = {
        **source_pricing,
        "standardPrice": standard_price,
        "msrp": uvp_price,
        "vat": source_pricing.get("vat", "FULL"),
    }
    if not re.fullmatch(r"[0-9]{13}", target_sku):
        raise PreparationError("TARGET_BARCODE_IDENTITY_MISMATCH", "EAN, productReference, and SKU must be the assigned 13-digit EAN.")
    package = {
        "productReference": target_sku,
        "sku": target_sku,
        "ean": target_sku,
        "productDescription": target_description,
        "mediaAssets": media_assets,
        "pricing": target_pricing,
        "logistics": dict(logistics) if isinstance(logistics, Mapping) else {},
        "compliance": dict(compliance) if isinstance(compliance, Mapping) else {},
    }
    if any(package.get(field) != target_sku for field in ("productReference", "sku", "ean")):
        raise PreparationError("TARGET_BARCODE_IDENTITY_MISMATCH", "EAN, productReference, and SKU must be identical.")
    if not isinstance(package["productDescription"].get("description"), str) or not package["productDescription"].get("description", "").strip():
        gaps.append("DESCRIPTION_MISSING")
    category_schema = {
        "verified": bool(category_record), "source": "OTTO_CATEGORY_SCHEMA" if category_record else "UNAVAILABLE",
        "account": account, "category": category_label,
        "categoryId": category_id or None, "attributes": schema_attrs,
        "capturedAt": datetime.now(timezone.utc).isoformat(),
        "referenceHash": hashlib.sha256(json.dumps(schema_attrs, sort_keys=True, ensure_ascii=False).encode()).hexdigest(),
    }
    content = {
        "sourceType": context["source_type"], "ottoProductResponse": dict(otto_product),
        "title": title, "sourceTitle": source_title, "titlePreparation": title_preparation,
        "category": category_label, "attributes": attrs, "images": images,
        "operatorEdit": ({"candidateEpisodeId": candidate_id, "version": int(edit_row["version"]),
                          "updatedBy": str(edit_row["updated_by"]), "updatedAt": edit_row["updated_at"].isoformat()}
                         if edit_row else None),
        "manualReview": ({"reviewedBy": str(edit_row["updated_by"]), "reviewedAt": edit_row["updated_at"].isoformat(),
                          "reason": "Operator-saved ProductDrawer fields incorporated into the prepared revision.",
                          "confirmations": confirmations} if edit_row else None),
        "attributeSchemaFilter": {
            "schemaVerified": bool(category_record),
            "acceptedCount": len(attrs),
            "excludedNames": sorted(filtered_attribute_names),
        },
    }
    source_extra = {
        "aftercoolGallery": dict(aftercool_gallery) if aftercool_gallery is not None else None,
        "logisticsEvidence": logistics_evidence,
        "operatorEditReference": source_snapshot_ref,
        "categorySchema": category_schema,
        "requiredTitleFacts": [],
        "verifiedTitleTerms": sorted(set(re.findall(r"[\w]+", source_title, flags=re.UNICODE))),
    }
    return content, package, sorted(set(gaps)), source_extra


def prepare_operation_revision(
    conn: Connection,
    *,
    account: str,
    operation_id: str,
    expected_version: int,
    preflight_context: Mapping[str, Any],
    otto_product: Mapping[str, Any],
    otto_prices: Mapping[str, Any],
    fulfillment: Mapping[str, Any],
    aftercool: Mapping[str, Any] | None,
    captured_at: datetime,
    actor: str,
    approved_evidence_types: Iterable[str],
    aftercool_gallery: Mapping[str, Any] | None = None,
    normalized_images: Mapping[str, Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    """Validate source snapshots, reserve only eligible GTIN, and append a revision."""
    if account not in _DISCOUNT_CENTS:
        raise PreparationError("INVALID_ACCOUNT", "Account must be JV or XL.")
    if not isinstance(captured_at, datetime) or captured_at.tzinfo is None:
        raise PreparationError("INVALID_CAPTURE_TIME", "Snapshot time must include a timezone.")
    if not isinstance(actor, str) or not actor.strip():
        raise PreparationError("ACTOR_REQUIRED", "An authenticated operator is required.")

    context = _load_context(
        conn,
        account=account,
        operation_id=operation_id,
        expected_version=expected_version,
        lock=True,
    )
    if not isinstance(preflight_context, Mapping):
        raise PreparationError("SOURCE_PREFLIGHT_REQUIRED", "Preparation must include its account-scoped read preflight.")
    stability_fields = (
        "operation_id", "source_product_id", "candidate_episode_id", "source_type", "aftercool_product_id",
        "aftercool_sku", "aftercool_ean", "factory_id", "factory_name", "original_title", "category",
        "observed_sku", "confirmed_ean", "period", "classification", "episode_state", "source_updated_at",
    )
    for field in stability_fields:
        if preflight_context.get(field) != context.get(field):
            raise PreparationError(
                "SOURCE_CHANGED_DURING_PREPARATION",
                "The stored source or OTTO candidate changed while source snapshots were being read.",
                {"changedField": field},
            )
    _validate_aftercool(context, account, aftercool)
    expected_sku = str(context["observed_sku"])
    for label, response in (("OTTO product", otto_product), ("OTTO standard price", otto_prices), ("OTTO fulfillment", fulfillment)):
        if not isinstance(response, Mapping) or response.get("sku") != expected_sku:
            raise PreparationError("OTTO_SKU_MISMATCH", f"{label} did not confirm the observed SKU.")
    saved_edit_price_cents = conn.execute(
        text(
            "SELECT price_cents FROM restart_product_edits "
            "WHERE account=:account AND candidate_episode_id=:id AND data_scope='PRODUCTION'"
        ),
        {"account": account, "id": str(context["candidate_episode_id"])},
    ).scalar_one_or_none()
    if type(saved_edit_price_cents) is int and saved_edit_price_cents > 0:
        otto_cents_opt: int | None = None
        standard_amount_opt: str | None = None
        try:
            otto_cents_opt, standard_amount_opt = _standard_price_cents(account, otto_prices)
        except PreparationError:
            otto_cents_opt, standard_amount_opt = None, None
        aftercool_cents_opt = aftercool.get("price_cents") if aftercool is not None else None
        price = manual_price_snapshot(
            saved_edit_price_cents,
            otto_price_cents=otto_cents_opt,
            aftercool_price_cents=aftercool_cents_opt if context["source_type"] in {"AFTERBUY", "AFTERCOOL"} else None,
            standard_amount=standard_amount_opt,
        )
    else:
        price = price_snapshot_from_sources(
            account,
            otto_prices,
            source_type=str(context["source_type"]),
            aftercool_price_cents=(aftercool.get("price_cents") if aftercool is not None else None),
        )

    allowed_types = tuple(approved_evidence_types)
    try:
        reservation = reserve_ean_for_operation(
            conn,
            account=account,
            operation_id=str(context["operation_id"]),
            approved_evidence_types=allowed_types,
        )
    except EanPoolError as error:
        raise PreparationError(error.code, str(error), error.details) from None
    if reservation.get("status") not in {"RESERVED", "USED"} or not reservation.get("ean"):
        raise PreparationError(
            str(reservation.get("code") or "GTIN_UNAVAILABLE"),
            "No eligible GTIN could be reserved for this operation.",
            {"quarantinedCount": reservation.get("quarantinedCount", 0)},
        )
    eligibility = validate_gtin_eligibility(
        conn,
        account=account,
        ean=str(reservation["ean"]),
        source_product_id=str(context["source_product_id"]),
        approved_evidence_types=allowed_types,
        operation_id=str(context["operation_id"]),
    )
    if not eligibility.eligible:
        raise PreparationError(eligibility.code, eligibility.message)
    target_sku = str(reservation["ean"])
    barcode_identity = target_barcode_identity(account=account, source_sku=expected_sku, barcode=target_sku)

    captured_iso = captured_at.astimezone(timezone.utc).isoformat()
    fulfillment_reference = default_fulfillment_reference()
    origin_decision = classify_product_origin(
        factory_name=str(context.get("factory_name") or ""),
        product_name=str((aftercool or {}).get("name") or (aftercool or {}).get("title")
                         or context.get("original_title") or ""),
        aftercool=aftercool,
        otto_product=otto_product,
    )
    target_fulfillment = resolve_target_fulfillment(
        account=account,
        target_sku=target_sku,
        source_sku=expected_sku,
        source_delivery=fulfillment,
        classification=origin_decision,
    )
    aftercool_identity = None
    if aftercool is not None:
        aftercool_identity = {
            key: aftercool.get(key)
            for key in (
                "source_type", "product_id", "aftercool_product_id", "ean", "factory_id",
                "factory_name", "name", "title", "category", "price_cents", "image_url", "image_urls",
                "matched_by", "attributes",
            )
            if key in aftercool
        }
    source_ref = f"OTTO:/v5/products/{expected_sku}"
    source_snapshot = {
        "account": account,
        "sourceProductId": str(context["source_product_id"]),
        "sourceType": context["source_type"],
        "sourceSku": expected_sku,
        "sourceEan": str(context["confirmed_ean"]),
        "period": context["period"],
        "classification": context["classification"],
        "capturedAt": captured_iso,
        "sourceRecordUpdatedAt": context["source_updated_at"].isoformat() if context["source_updated_at"] else None,
        "ottoProductResponse": dict(otto_product),
        "aftercoolIdentity": aftercool_identity,
        "references": [
            {"system": "OTTO", "method": "GET", "resource": f"/v5/products/{expected_sku}"},
            {"system": "OTTO", "method": "GET", "resource": f"/v5/products/{expected_sku}/prices"},
            {"system": "OTTO", "method": "GET", "resource": f"/v1/availability/product-delivery-information/{expected_sku}"},
            fulfillment_reference,
            COMPLIANCE_REFERENCE,
        ] + ([{"system": "Aftercool", "method": "GET", "resource": "/api/products", "productId": str(context["aftercool_product_id"])}] if aftercool is not None else []),
    }
    content, otto_product_payload, readiness_gaps, source_extra = _build_target_content(
        conn,
        context=context,
        account=account,
        otto_product=otto_product,
        target_sku=target_sku,
        price=price,
        source_ref=source_ref,
        candidate_id=str(context["candidate_episode_id"]),
        aftercool=aftercool, aftercool_gallery=aftercool_gallery,
        normalized_images=normalized_images,
    )
    content["aftercoolIdentity"] = aftercool_identity
    source_snapshot.update(source_extra)
    if any(
        isinstance(image, Mapping) and "OttoRestart:catalog-image" in (image.get("sourceRefs") or ())
        for image in (content.get("images") or ())
    ):
        source_snapshot["references"].append({
            "system": "OttoRestart",
            "method": "STORED_SOURCE_PRODUCT",
            "resource": "catalog-image",
            "sourceProductId": str(context["source_product_id"]),
            "sourceEan": str(context["confirmed_ean"]),
        })
    from services.portal_media_service import (
        PORTAL_MEDIA_METHOD,
        PORTAL_MEDIA_RESOURCE,
        PORTAL_MEDIA_SOURCE_REF,
        PORTAL_MEDIA_SYSTEM,
    )
    if any(
        isinstance(image, Mapping) and PORTAL_MEDIA_SOURCE_REF in (image.get("sourceRefs") or ())
        for image in (content.get("images") or ())
    ):
        source_snapshot["references"].append({
            "system": PORTAL_MEDIA_SYSTEM,
            "method": PORTAL_MEDIA_METHOD,
            "resource": PORTAL_MEDIA_RESOURCE,
            "account": account,
            "sourceProductId": str(context["source_product_id"]),
            "sourceSku": expected_sku,
        })
    from services.image_processor import (
        IMAGE_NORMALIZER_METHOD,
        IMAGE_NORMALIZER_RESOURCE,
        IMAGE_NORMALIZER_SOURCE_REF,
        IMAGE_NORMALIZER_SYSTEM,
    )
    upscaled_entries = [
        dict(entry)
        for entry in (normalized_images.values() if isinstance(normalized_images, Mapping) else ())
        if isinstance(entry, Mapping) and (entry.get("upscaled") is True or entry.get("formatConverted") is True)
    ]
    if upscaled_entries or any(
        isinstance(image, Mapping) and IMAGE_NORMALIZER_SOURCE_REF in (image.get("sourceRefs") or ())
        for image in (content.get("images") or ())
    ):
        source_snapshot["imageNormalization"] = upscaled_entries
        source_snapshot["references"].append({
            "system": IMAGE_NORMALIZER_SYSTEM,
            "method": IMAGE_NORMALIZER_METHOD,
            "resource": IMAGE_NORMALIZER_RESOURCE,
            "account": account,
            "sourceEan": str(context["confirmed_ean"]),
        })
    if aftercool_gallery is not None:
        source_snapshot["references"].append({"system": "Aftercool", "method": "GET", "resource": "/api/products/by-ean",
                                              "account": account, "ean": str(context["confirmed_ean"]), "dataset": "lister"})
    if source_extra.get("operatorEditReference"):
        source_snapshot["references"].append(source_extra["operatorEditReference"])
    fulfillment_snapshot = {
        "sourceSku": expected_sku,
        "capturedAt": captured_iso,
        "source": "OTTO_PRODUCT_DELIVERY_INFORMATION",
        "response": dict(fulfillment),
        "target": target_fulfillment,
        "classification": origin_decision,
    }
    target_identity = {
        **barcode_identity,
        "verified": True,
        "sourceRef": source_ref,
    }
    payload = {
        "account": account,
        "sourceProductId": str(context["source_product_id"]),
        "sourceSku": expected_sku,
        "sourceEan": str(context["confirmed_ean"]),
        "targetSku": target_sku,
        "newEan": target_sku,
        "productReference": target_sku,
        "priceCents": price["targetPriceCents"],
        "targetIdentity": target_identity,
        "title": content["title"],
        "category": content["category"],
        "attributes": content["attributes"],
        "images": content["images"],
        "ottoProductPayload": otto_product_payload,
        "readinessGaps": readiness_gaps,
    }
    try:
        next_version = expected_version if reservation.get("reused") else expected_version + 1
        revision = append_operation_revision(
            conn,
            account=account,
            operation_id=str(context["operation_id"]),
            expected_version=next_version,
            source_snapshot=source_snapshot,
            content=content,
            price_snapshot={**price, "capturedAt": captured_iso, "sourceSku": expected_sku},
            fulfillment_snapshot=fulfillment_snapshot,
            gtin_evidence_ids=eligibility.evidence_ids,
            payload=payload,
            actor=actor,
        )
    except OperationError as error:
        raise PreparationError(error.code, str(error), error.details) from None

    return {
        **revision,
        "account": account,
        "operationId": str(context["operation_id"]),
        "gtin": str(reservation["ean"]),
        "targetPriceCents": price["targetPriceCents"],
        "preparationState": "PAYLOAD_PREPARED_WITH_GAPS" if readiness_gaps else "PAYLOAD_PREPARED",
        "readinessGaps": readiness_gaps,
    }


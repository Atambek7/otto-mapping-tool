"""Account-scoped service to push manually changed prices directly to OTTO Market via POST /v5/products/prices."""

from __future__ import annotations

import datetime
import logging
import time
from decimal import Decimal
from typing import Any, Callable, Dict, List, Optional

from sqlalchemy.orm import Session

import models
from services.aftercool_service import parse_price
from services.otto_client import OttoMarketClient

logger = logging.getLogger(__name__)

MAX_OTTO_PRICES_BATCH_SIZE = 500
DEFAULT_CURRENCY = "EUR"


def format_canonical_price(price_val: Any) -> Optional[str]:
    """Normalize a positive price into canonical string ('499' or '499.99')."""
    parsed = parse_price(price_val)
    if parsed is None:
        return None
    if parsed == parsed.to_integral_value():
        return str(int(parsed))
    return f"{parsed:.2f}"


def is_price_pending_otto_push(
    has_manual_price: Optional[bool],
    price: Optional[str],
    otto_price_synced_value: Optional[str],
) -> bool:
    """Return True if a mapping has a valid manual price not yet synced to OTTO."""
    if not has_manual_price:
        return False
    canonical = format_canonical_price(price)
    if canonical is None:
        return False
    synced = format_canonical_price(otto_price_synced_value) if otto_price_synced_value else None
    return synced != canonical


def _extract_task_href(resp_body: Any) -> Optional[str]:
    if not isinstance(resp_body, dict):
        return None
    links = resp_body.get("links")
    if isinstance(links, list):
        for link in links:
            if isinstance(link, dict) and link.get("rel") == "self" and link.get("href"):
                return str(link["href"])
        for link in links:
            if isinstance(link, dict) and link.get("href"):
                return str(link["href"])
    process_uuid = resp_body.get("processUuid") or resp_body.get("process_uuid")
    if process_uuid:
        return str(process_uuid)
    return None


def _extract_failed_sku_errors(failed_results: List[Dict[str, Any]]) -> Dict[str, str]:
    errors_by_sku: Dict[str, str] = {}
    for entry in failed_results or []:
        if not isinstance(entry, dict):
            continue
        sku = str(entry.get("sku") or "").strip()
        if not sku:
            continue
        msgs: List[str] = []
        raw_errors = entry.get("errors")
        if isinstance(raw_errors, list):
            for err in raw_errors:
                if isinstance(err, dict):
                    code = err.get("code") or ""
                    title = err.get("title") or err.get("detail") or err.get("message") or ""
                    part = f"{code}: {title}".strip(": ")
                    if part:
                        msgs.append(part)
                elif err:
                    msgs.append(str(err))
        elif entry.get("message") or entry.get("detail"):
            msgs.append(str(entry.get("message") or entry.get("detail")))
        errors_by_sku[sku] = "; ".join(msgs) if msgs else "OTTO rejected price update"
    return errors_by_sku


def preview_factory_price_updates(
    db: Session,
    *,
    account: str,
    factory_id: str,
    product_eans: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Return all mappings in the factory/account with unsynced manual price changes (all statuses)."""
    from services.factory_exclusions import excluded_eans

    acc = str(account or "").strip().upper()
    if acc not in {"JV", "XL"}:
        raise ValueError("Account must be JV or XL.")

    query = db.query(models.ProductMapping).filter(
        models.ProductMapping.account_name == acc,
        models.ProductMapping.factory_id == str(factory_id),
        models.ProductMapping.has_manual_price.is_(True),
        models.ProductMapping.price.isnot(None),
    )
    if product_eans is not None:
        clean_eans = [str(e).strip() for e in product_eans if e and str(e).strip()]
        if not clean_eans:
            return {"account": acc, "factory_id": str(factory_id), "count": 0, "items": []}
        query = query.filter(models.ProductMapping.product_ean.in_(clean_eans))

    excluded = excluded_eans(db, acc, str(factory_id))
    rows = query.order_by(models.ProductMapping.product_ean.asc()).all()

    items: List[Dict[str, Any]] = []
    for m in rows:
        if m.product_ean in excluded:
            continue
        canonical = format_canonical_price(m.price)
        if canonical is None:
            continue
        if not is_price_pending_otto_push(m.has_manual_price, m.price, m.otto_price_synced_value):
            continue
        parsed_dec = parse_price(canonical)
        items.append({
            "ean": m.product_ean,
            "sku": m.product_ean,
            "product_name": m.product_name or m.product_ean,
            "status": m.status or "Not Mapped",
            "price": canonical,
            "amount": float(parsed_dec) if parsed_dec is not None else None,
            "previous_synced_price": m.otto_price_synced_value,
            "otto_price_synced_at": m.otto_price_synced_at.isoformat() if m.otto_price_synced_at else None,
        })

    return {
        "account": acc,
        "factory_id": str(factory_id),
        "count": len(items),
        "items": items,
    }


def push_factory_price_updates(
    db: Session,
    *,
    account: str,
    factory_id: str,
    product_eans: Optional[List[str]] = None,
    client_factory: Optional[Callable[[str, str], OttoMarketClient]] = None,
    poll_interval_seconds: float = 2.0,
    max_poll_seconds: float = 20.0,
) -> Dict[str, Any]:
    """Push unsynced manual prices for a factory/account directly to OTTO Market POST /v5/products/prices."""
    preview = preview_factory_price_updates(
        db, account=account, factory_id=factory_id, product_eans=product_eans
    )
    acc = preview["account"]
    candidates = preview["items"]
    if not candidates:
        return {
            "status": "success",
            "account": acc,
            "factory_id": str(factory_id),
            "total_sent": 0,
            "succeeded_count": 0,
            "failed_count": 0,
            "pending_count": 0,
            "succeeded": [],
            "failed": [],
            "pending_tasks": [],
        }

    settings = (
        db.query(models.AccountSettings)
        .filter(models.AccountSettings.account_name == acc)
        .first()
    )
    if not settings or not settings.otto_client_id or not settings.otto_client_secret:
        raise ValueError(f"OTTO API credentials are not configured for account {acc}.")

    client_id = settings.otto_client_id
    client_secret = settings.otto_client_secret
    # Release read transaction before performing external OTTO API calls.
    db.rollback()

    client = (
        client_factory(client_id, client_secret)
        if client_factory is not None
        else OttoMarketClient(client_id, client_secret)
    )

    succeeded: List[Dict[str, Any]] = []
    failed: List[Dict[str, Any]] = []
    pending_tasks: List[Dict[str, Any]] = []

    for start in range(0, len(candidates), MAX_OTTO_PRICES_BATCH_SIZE):
        chunk = candidates[start : start + MAX_OTTO_PRICES_BATCH_SIZE]
        payload = [
            {
                "sku": item["sku"],
                "standardPrice": {
                    "amount": float(Decimal(item["price"])),
                    "currency": DEFAULT_CURRENCY,
                },
            }
            for item in chunk
        ]

        res = client.update_prices(payload)
        status_code = int(res.get("status_code") or 0)
        resp_body = res.get("response")

        if status_code not in (200, 201, 202):
            err_msg = res.get("error") or (
                resp_body.get("detail") or resp_body.get("message") or str(resp_body)
                if isinstance(resp_body, dict)
                else str(resp_body or f"HTTP {status_code}")
            )
            for item in chunk:
                failed.append({
                    "ean": item["ean"],
                    "sku": item["sku"],
                    "price": item["price"],
                    "error": f"HTTP {status_code}: {err_msg}",
                })
            continue

        task_href = _extract_task_href(resp_body)
        if not task_href:
            # Synchronous 200/201/202 without async task link -> treat batch as accepted.
            for item in chunk:
                succeeded.append({
                    "ean": item["ean"],
                    "sku": item["sku"],
                    "price": item["price"],
                })
            continue

        # Poll async OTTO update-task for bounded time.
        deadline = time.monotonic() + max(0.0, max_poll_seconds)
        final_state = "pending"
        task_data: Dict[str, Any] = {}
        while True:
            task_data = client.get_update_task(task_href)
            raw_state = str(task_data.get("state") or task_data.get("status") or "").strip().lower()
            if raw_state in {"done", "finished", "completed"}:
                final_state = "done"
                break
            if raw_state in {"failed", "error"}:
                final_state = "failed"
                break
            if time.monotonic() >= deadline:
                final_state = "pending"
                break
            time.sleep(max(0.05, poll_interval_seconds))

        if final_state == "pending":
            pending_tasks.append({
                "task_href": task_href,
                "count": len(chunk),
                "eans": [item["ean"] for item in chunk],
            })
            continue

        failed_details = client.get_task_failed_details(task_href)
        failed_by_sku = _extract_failed_sku_errors(failed_details)

        if final_state == "failed" and not failed_by_sku:
            for item in chunk:
                failed.append({
                    "ean": item["ean"],
                    "sku": item["sku"],
                    "price": item["price"],
                    "error": "OTTO price update task failed",
                })
            continue

        for item in chunk:
            sku_err = failed_by_sku.get(item["sku"])
            if sku_err:
                failed.append({
                    "ean": item["ean"],
                    "sku": item["sku"],
                    "price": item["price"],
                    "error": sku_err,
                })
            else:
                succeeded.append({
                    "ean": item["ean"],
                    "sku": item["sku"],
                    "price": item["price"],
                })

    # Persist synced price markers strictly for confirmed succeeded EANs.
    if succeeded:
        now_utc = datetime.datetime.now(datetime.timezone.utc)
        succeeded_map = {item["ean"]: item["price"] for item in succeeded}
        db_rows = (
            db.query(models.ProductMapping)
            .filter(
                models.ProductMapping.account_name == acc,
                models.ProductMapping.factory_id == str(factory_id),
                models.ProductMapping.product_ean.in_(list(succeeded_map.keys())),
            )
            .all()
        )
        for m in db_rows:
            pushed_price = succeeded_map.get(m.product_ean)
            if pushed_price is not None:
                m.otto_price_synced_value = pushed_price
                m.otto_price_synced_at = now_utc
        db.commit()

    overall_status = (
        "error"
        if failed and not succeeded and not pending_tasks
        else "partial"
        if failed or pending_tasks
        else "success"
    )
    return {
        "status": overall_status,
        "account": acc,
        "factory_id": str(factory_id),
        "total_sent": len(candidates),
        "succeeded_count": len(succeeded),
        "failed_count": len(failed),
        "pending_count": sum(t["count"] for t in pending_tasks),
        "succeeded": succeeded,
        "failed": failed,
        "pending_tasks": pending_tasks,
    }

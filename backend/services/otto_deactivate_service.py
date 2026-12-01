"""Account-scoped OTTO product deactivation, local mapping reset, and safe Drip Feed removal."""

from __future__ import annotations

import logging
import re
from collections import Counter
from typing import Any, Callable, Dict, List, Optional, Tuple

from sqlalchemy.orm import Session

import models
from services.otto_client import OttoMarketClient

logger = logging.getLogger(__name__)

MAX_OTTO_ACTIVE_STATUS_BATCH_SIZE = 500
_EAN_SPLIT_RE = re.compile(r"[\s,;|\t\r\n]+")
_EAN_VALID_RE = re.compile(r"^\d{8,14}$")


def parse_eans(raw_eans: List[str]) -> Tuple[List[str], List[str]]:
    """
    Normalize, deduplicate, and split incoming EAN tokens into (valid_eans, invalid_tokens).
    Preserves input order for deterministic batching.
    """
    valid: List[str] = []
    invalid: List[str] = []
    seen_valid = set()
    seen_invalid = set()

    for entry in raw_eans or []:
        for token in _EAN_SPLIT_RE.split(str(entry or "").strip()):
            clean = token.strip()
            if not clean:
                continue
            if _EAN_VALID_RE.match(clean):
                if clean not in seen_valid:
                    seen_valid.add(clean)
                    valid.append(clean)
            else:
                if clean.lower() == "ean":
                    continue
                if clean not in seen_invalid:
                    seen_invalid.add(clean)
                    invalid.append(clean)
    return valid, invalid


def _normalize_account(account: Any) -> models.AccountType:
    acc_str = account.value if hasattr(account, "value") else str(account or "").strip().upper()
    if acc_str not in ("JV", "XL"):
        raise ValueError("Account must be JV or XL")
    return models.AccountType(acc_str)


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


def preview_deactivation(db: Session, account: Any, raw_eans: List[str]) -> Dict[str, Any]:
    """Read-only preview of what deactivation will affect in DB and Drip Feed."""
    acc_enum = _normalize_account(account)
    valid_eans, invalid_tokens = parse_eans(raw_eans)

    if not valid_eans:
        return {
            "account": acc_enum.value,
            "total_valid_eans": 0,
            "invalid_tokens": invalid_tokens,
            "found_in_db": 0,
            "not_in_db": 0,
            "statuses": {},
            "drip_pending_count": 0,
            "drip_processing_count": 0,
            "affected_plan_ids": [],
        }

    mappings = (
        db.query(models.ProductMapping)
        .filter(
            models.ProductMapping.account_name == acc_enum,
            models.ProductMapping.product_ean.in_(valid_eans),
        )
        .all()
    )
    status_counts = Counter((m.status or "Not Mapped") for m in mappings)

    active_plan_statuses = (
        models.PlanStatus.ACTIVE,
        models.PlanStatus.PAUSED,
        models.PlanStatus.DRAFT,
    )
    queue_rows = (
        db.query(models.PublishQueueItem, models.PublishPlan)
        .join(models.PublishPlan, models.PublishPlan.id == models.PublishQueueItem.plan_id)
        .filter(
            models.PublishPlan.account_name == acc_enum,
            models.PublishPlan.status.in_(active_plan_statuses),
            models.PublishQueueItem.product_ean.in_(valid_eans),
            models.PublishQueueItem.status.in_(
                (models.QueueItemStatus.PENDING, models.QueueItemStatus.PROCESSING)
            ),
        )
        .all()
    )

    pending_eans = set()
    processing_eans = set()
    affected_plans = set()
    for q_item, plan in queue_rows:
        affected_plans.add(plan.id)
        if q_item.status == models.QueueItemStatus.PENDING:
            pending_eans.add(q_item.product_ean)
        elif q_item.status == models.QueueItemStatus.PROCESSING:
            processing_eans.add(q_item.product_ean)

    return {
        "account": acc_enum.value,
        "total_valid_eans": len(valid_eans),
        "invalid_tokens": invalid_tokens,
        "found_in_db": len(mappings),
        "not_in_db": len(valid_eans) - len(mappings),
        "statuses": dict(status_counts),
        "drip_pending_count": len(pending_eans),
        "drip_processing_count": len(processing_eans),
        "affected_plan_ids": sorted(affected_plans),
    }


def execute_deactivation(
    db: Session,
    account: Any,
    raw_eans: List[str],
    client_factory: Optional[Callable[[str], OttoMarketClient]] = None,
) -> Dict[str, Any]:
    """
    Deactivate SKUs on OTTO via POST /v5/products/active-status (active=false),
    safely remove PENDING items from active/paused/draft Drip Feed schedules without
    breaking remaining days, delete ProductAttribute rows, and reset ProductMapping
    to 'Not Mapped' (Без категории).
    """
    acc_enum = _normalize_account(account)
    acc_str = acc_enum.value
    valid_eans, invalid_tokens = parse_eans(raw_eans)

    if not valid_eans:
        return {
            "status": "success",
            "account": acc_str,
            "total_valid_eans": 0,
            "invalid_tokens": invalid_tokens,
            "otto_batches": [],
            "otto_accepted_count": 0,
            "otto_failed_count": 0,
            "mappings_reset_count": 0,
            "attributes_deleted_count": 0,
            "drip_removed_count": 0,
            "affected_plans": [],
            "processing_warnings": [],
        }

    # 1. Send deactivation requests to OTTO API in batches of up to 500 SKUs
    if client_factory is not None:
        client = client_factory(acc_str)
    else:
        settings = (
            db.query(models.AccountSettings)
            .filter(models.AccountSettings.account_name == acc_str)
            .first()
        )
        if not settings or not settings.otto_client_id or not settings.otto_client_secret:
            raise ValueError(f"OTTO API credentials are not configured for account {acc_str}.")
        client_id = settings.otto_client_id
        client_secret = settings.otto_client_secret
        db.rollback()
        client = OttoMarketClient(client_id, client_secret)

    otto_batches: List[Dict[str, Any]] = []
    otto_accepted_count = 0
    otto_failed_count = 0

    for i in range(0, len(valid_eans), MAX_OTTO_ACTIVE_STATUS_BATCH_SIZE):
        chunk = valid_eans[i : i + MAX_OTTO_ACTIVE_STATUS_BATCH_SIZE]
        res = client.update_active_status(chunk, active=False)
        status_code = int(res.get("status_code") or 0)
        accepted = status_code in (200, 202)
        if accepted:
            otto_accepted_count += len(chunk)
        else:
            otto_failed_count += len(chunk)
        otto_batches.append(
            {
                "batch_index": (i // MAX_OTTO_ACTIVE_STATUS_BATCH_SIZE) + 1,
                "sku_count": len(chunk),
                "status_code": status_code,
                "accepted": accepted,
                "task_href": _extract_task_href(res.get("response")),
                "error": res.get("error") or (
                    str(res.get("response"))[:300] if not accepted and res.get("response") else None
                ),
            }
        )

    # 2. Safely remove PENDING items from ACTIVE / PAUSED / DRAFT Drip Feed plans
    #    without breaking remaining scheduled days or total_products counters.
    active_plan_statuses = (
        models.PlanStatus.ACTIVE,
        models.PlanStatus.PAUSED,
        models.PlanStatus.DRAFT,
    )
    queue_rows = (
        db.query(models.PublishQueueItem, models.PublishPlan)
        .join(models.PublishPlan, models.PublishPlan.id == models.PublishQueueItem.plan_id)
        .filter(
            models.PublishPlan.account_name == acc_enum,
            models.PublishPlan.status.in_(active_plan_statuses),
            models.PublishQueueItem.product_ean.in_(valid_eans),
            models.PublishQueueItem.status.in_(
                (models.QueueItemStatus.PENDING, models.QueueItemStatus.PROCESSING)
            ),
        )
        .all()
    )

    drip_removed_count = 0
    processing_warnings: List[Dict[str, Any]] = []
    touched_plans: Dict[int, models.PublishPlan] = {}

    for q_item, plan in queue_rows:
        if q_item.status == models.QueueItemStatus.PROCESSING:
            processing_warnings.append(
                {
                    "ean": q_item.product_ean,
                    "plan_id": plan.id,
                    "message": "Товар прямо сейчас отправляется воркером (PROCESSING); строка очереди оставлена, локальный маппинг сброшен.",
                }
            )
            continue
        db.delete(q_item)
        drip_removed_count += 1
        touched_plans[plan.id] = plan

    db.flush()

    affected_plans_summary: List[Dict[str, Any]] = []
    for plan_id, plan in sorted(touched_plans.items()):
        remaining_items = (
            db.query(models.PublishQueueItem.status)
            .filter(models.PublishQueueItem.plan_id == plan_id)
            .all()
        )
        remaining_statuses = [st for (st,) in remaining_items]
        plan.total_products = len(remaining_statuses)
        has_unfinished = any(
            st in (models.QueueItemStatus.PENDING, models.QueueItemStatus.PROCESSING)
            for st in remaining_statuses
        )
        if not has_unfinished:
            has_published = any(st == models.QueueItemStatus.PUBLISHED for st in remaining_statuses)
            plan.status = models.PlanStatus.COMPLETED if has_published else models.PlanStatus.CANCELLED
        affected_plans_summary.append(
            {
                "plan_id": plan_id,
                "factory_id": plan.factory_id,
                "remaining_products": plan.total_products,
                "status": plan.status.value if hasattr(plan.status, "value") else str(plan.status),
            }
        )

    # 3. Delete all ProductAttribute rows for (account, ean) and reset ProductMapping to Not Mapped
    attributes_deleted_count = (
        db.query(models.ProductAttribute)
        .filter(
            models.ProductAttribute.account_name == acc_enum,
            models.ProductAttribute.product_ean.in_(valid_eans),
        )
        .delete(synchronize_session=False)
    )

    mappings = (
        db.query(models.ProductMapping)
        .filter(
            models.ProductMapping.account_name == acc_enum,
            models.ProductMapping.product_ean.in_(valid_eans),
        )
        .all()
    )

    affected_factory_ids = set()
    for m in mappings:
        if m.factory_id:
            affected_factory_ids.add(str(m.factory_id))
        m.category_id = None
        m.status = "Not Mapped"
        m.missing_attributes = ["Category is not selected"]
        m.last_error = None
        m.ai_attributes = []
        m.needs_republish = False
        m.published_at = None

    db.commit()

    # Best-effort Redis cache invalidation for affected factories
    if affected_factory_ids:
        try:
            from services.redis_cache import redis_client
            if redis_client:
                for fid in affected_factory_ids:
                    redis_client.delete(f"authoritative_eans:{acc_str}:{fid}")
        except Exception:
            pass

    return {
        "status": "success",
        "account": acc_str,
        "total_valid_eans": len(valid_eans),
        "invalid_tokens": invalid_tokens,
        "otto_batches": otto_batches,
        "otto_accepted_count": otto_accepted_count,
        "otto_failed_count": otto_failed_count,
        "mappings_reset_count": len(mappings),
        "attributes_deleted_count": int(attributes_deleted_count or 0),
        "drip_removed_count": drip_removed_count,
        "affected_plans": affected_plans_summary,
        "processing_warnings": processing_warnings,
    }

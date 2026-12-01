"""Enriched production event history queries, importance filtering, and semantic tone classification."""

from __future__ import annotations

import json
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection

VALID_EVENT_TONES = ("success", "error", "progress", "info", "settings")
VALID_EVENT_VIEWS = ("important", "all")

UUID_REGEX = r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"

SUCCESS_EVENT_TYPES = (
    "OTTO_PUBLICATION_CONFIRMED",
    "OTTO_AVAILABILITY_VERIFIED",
    "OTTO_AVAILABILITY_READBACK_VERIFIED",
    "OTTO_MEDIA_UPDATE_VERIFIED",
    "RESTART_RETRY_AUTHORIZED",
    "DRIP_ITEM_READY_TO_SUBMIT",
    "DRIP_TRIGGER_NOW_COMPLETED",
)

ERROR_EVENT_TYPES = (
    "DRIP_PREPARATION_FAILED",
    "OTTO_SUBMISSION_PREPARED_REJECTED",
    "OTTO_SUBMISSION_DISPATCH_INTERRUPTED",
    "OTTO_PROCESSING_NEEDS_REVIEW",
    "OTTO_AVAILABILITY_NEEDS_REVIEW",
    "OTTO_AVAILABILITY_DISPATCH_INTERRUPTED",
    "OTTO_AVAILABILITY_VERIFY_NEEDS_REVIEW",
    "OTTO_ONLINE_CONFIRMATION_NEEDS_REVIEW",
    "PRODUCT_EDIT_INVALIDATED_APPROVAL",
    "RESTART_AUTHORIZATION_EXPIRED",
    "RESTART_OPERATION_CANCELLED",
    "DRIP_BATCH_CANCELLED",
    "DISCOVERY_SCHEDULE_PAUSED",
)

SETTINGS_EVENT_TYPES = (
    "AI_MODEL_UPDATED",
    "DISCOVERY_BASELINE_CONFIRMED",
    "DISCOVERY_SCHEDULE_ENABLED",
    "DISCOVERY_SCHEDULE_DISABLED",
    "DRIP_BATCH_DRAFT_CREATED",
    "DRIP_BATCH_STARTED",
    "DRIP_BATCH_RESUMED",
)

INFO_EVENT_TYPES = (
    "EAN_POOL_IMPORTED",
    "EAN_RESERVED",
    "EAN_ASSIGNED",
    "PORTAL_MEDIA_IMPORTED",
    "PRODUCT_SOURCE_SYNCHRONIZED",
    "SOURCE_LINKED",
    "IMPORT_RUN_REPLACED",
    "RESTART_OPERATION_CREATED",
    "RESTART_REVISION_CREATED",
    "RESTART_MANUAL_REVIEW_RECORDED",
    "RESTART_HISTORY_REVIEWED",
    "OTTO_AVAILABILITY_MANUALLY_RESOLVED",
    "GTIN_EVIDENCE_SUBMITTED",
)

# Internal Celery/worker telemetry and high-volume routine background imports
# hidden by default in the content-manager "important" view (always shown in "all").
TECHNICAL_OR_BULK_EVENT_TYPES = (
    "OTTO_SUBMISSION_JOB_ENQUEUED",
    "OTTO_SUBMISSION_ATTEMPT_PREPARED",
    "OTTO_SUBMISSION_DISPATCH_CLAIMED",
    "OTTO_AVAILABILITY_JOB_ENQUEUED",
    "OTTO_AVAILABILITY_DISPATCH_CLAIMED",
    "OTTO_AVAILABILITY_VERIFY_ENQUEUED",
    "OTTO_AVAILABILITY_VERIFY_REQUESTED",
    "OTTO_AVAILABILITY_RETRY_SCHEDULED",
    "OTTO_PROCESSING_POLL_UNAVAILABLE",
    "OTTO_ONLINE_RECHECK_REQUESTED",
    "OTTO_PROCESSING_RECHECK_REQUESTED",
    "OTTO_MEDIA_UPDATE_PREPARED",
    "OTTO_MEDIA_UPDATE_DISPATCHING",
    "OTTO_MEDIA_UPDATE_DISPATCHED",
    "OTTO_MEDIA_UPDATE_RESPONSE",
    "DRIP_AUTOMATIC_PREPARATION_STARTED",
    "DRIP_ANTI_COLLISION_DELAYED",
    "DRIP_TRIGGER_NOW_REQUESTED",
    "DRIP_TRIGGER_NOW_DISPATCHED",
    "DRIP_TRIGGER_NOW_SKIPPED",
    "DRIP_TRIGGER_NOW_NO_DUE_ITEMS",
    "DRIP_PLAN_REQUEST_RETRIED",
    "DRIP_ITEM_READY_TO_SUBMIT",
    "RESTART_REVISION_CREATED",
    "RESTART_HISTORY_REVIEWED",
    "RESTART_OPERATION_CREATED",
    "PORTAL_MEDIA_IMPORTED",
    "PRODUCT_SOURCE_SYNCHRONIZED",
)


def _sql_in_list(values: tuple[str, ...]) -> str:
    return ", ".join(f"'{item}'" for item in values)


def event_tone_sql(alias: str = "ev") -> str:
    """Return a Postgres CASE expression matching ``classify_event_tone``."""
    return f"""
    CASE
      WHEN {alias}.event_type IN ({_sql_in_list(SUCCESS_EVENT_TYPES)}) THEN 'success'
      WHEN {alias}.event_type IN ({_sql_in_list(ERROR_EVENT_TYPES)}) THEN 'error'
      WHEN {alias}.event_type IN ({_sql_in_list(SETTINGS_EVENT_TYPES)}) THEN 'settings'
      WHEN {alias}.event_type IN ({_sql_in_list(INFO_EVENT_TYPES)}) THEN 'info'
      WHEN {alias}.event_type = 'RESTART_QC_COMPLETED' THEN
        CASE
          WHEN UPPER(COALESCE({alias}.metadata_json->>'decision', '')) LIKE 'PASSED%'
            OR UPPER({alias}.summary) LIKE '%PASSED%' THEN 'success'
          WHEN UPPER(COALESCE({alias}.metadata_json->>'decision', '')) = 'MANUAL_REQUIRED'
            OR UPPER({alias}.summary) LIKE '%MANUAL_REQUIRED%' THEN 'progress'
          ELSE 'error'
        END
      WHEN {alias}.event_type = 'OTTO_SUBMISSION_RESULT_RECORDED' THEN
        CASE
          WHEN UPPER(COALESCE({alias}.metadata_json->>'attemptStatus', {alias}.metadata_json->>'status', '')) IN ('ACCEPTED', 'SUCCEEDED', 'OK') THEN 'success'
          WHEN UPPER(COALESCE({alias}.metadata_json->>'attemptStatus', {alias}.metadata_json->>'status', '')) IN ('REJECTED', 'FAILED', 'ERROR') THEN 'error'
          ELSE 'progress'
        END
      WHEN {alias}.event_type = 'OTTO_AVAILABILITY_RESULT_RECORDED' THEN
        CASE
          WHEN UPPER(COALESCE({alias}.metadata_json->>'status', {alias}.metadata_json->>'attemptStatus', '')) IN ('ACCEPTED', 'SUCCEEDED', 'APPLIED') THEN 'success'
          WHEN UPPER(COALESCE({alias}.metadata_json->>'status', {alias}.metadata_json->>'attemptStatus', '')) IN ('RETRY_WAIT', 'UNKNOWN') THEN 'progress'
          WHEN UPPER(COALESCE({alias}.metadata_json->>'status', {alias}.metadata_json->>'attemptStatus', '')) IN ('REJECTED', 'FAILED', 'ERROR')
            OR NULLIF({alias}.metadata_json->>'errorCode', '') IS NOT NULL THEN 'error'
          WHEN ({alias}.metadata_json->>'httpStatus') IN ('200', '202') THEN 'success'
          ELSE 'progress'
        END
      WHEN {alias}.event_type = 'OTTO_PROCESSING_RESULT' THEN
        CASE
          WHEN UPPER(COALESCE({alias}.metadata_json->>'result', '')) IN ('FAILED', 'REJECTED', 'ERROR')
            OR NULLIF({alias}.metadata_json->>'errorCode', '') IS NOT NULL THEN 'error'
          ELSE 'success'
        END
      WHEN {alias}.event_type = 'OTTO_MEDIA_UPDATE_PROCESSING' THEN
        CASE
          WHEN UPPER(COALESCE({alias}.metadata_json->>'result', '')) IN ('FAILED', 'REJECTED', 'ERROR')
            OR NULLIF({alias}.metadata_json->>'errorCode', '') IS NOT NULL THEN 'error'
          WHEN UPPER(COALESCE({alias}.metadata_json->>'result', '')) IN ('SUCCEEDED', 'OK') THEN 'success'
          ELSE 'progress'
        END
      WHEN {alias}.event_type = 'GTIN_EVIDENCE_REVIEWED' THEN
        CASE
          WHEN UPPER(COALESCE({alias}.metadata_json->>'decision', '')) IN ('APPROVE', 'APPROVED')
            OR UPPER({alias}.summary) LIKE '%APPROVED%' THEN 'success'
          ELSE 'error'
        END
      ELSE 'progress'
    END
    """.strip()


def is_important_event_sql(alias: str = "ev", tone_alias: str | None = None) -> str:
    """Return a Postgres boolean expression matching ``is_important_event``."""
    tone_expr = tone_alias if tone_alias is not None else f"({event_tone_sql(alias)})"
    return f"""
    (
      {tone_expr} = 'error'
      OR (
        {alias}.event_type NOT IN ({_sql_in_list(TECHNICAL_OR_BULK_EVENT_TYPES)})
        AND NOT (
          {alias}.event_type = 'OTTO_AVAILABILITY_RESULT_RECORDED'
          AND {tone_expr} = 'success'
        )
      )
    )
    """.strip()


def _parse_metadata(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else {}
        except Exception:
            return {}
    return {}


def _parse_json_any(raw: Any) -> Any:
    if raw is None or isinstance(raw, (dict, list)):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            return json.loads(raw)
        except Exception:
            return None
    return None


def classify_event_tone(
    event_type: str,
    summary: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> str:
    """Classify an audit event into one of the five UI semantic tones."""
    meta = metadata or {}
    text_summary = (summary or "").upper()

    if event_type in SUCCESS_EVENT_TYPES:
        return "success"
    if event_type in ERROR_EVENT_TYPES:
        return "error"
    if event_type in SETTINGS_EVENT_TYPES:
        return "settings"
    if event_type in INFO_EVENT_TYPES:
        return "info"

    if event_type == "RESTART_QC_COMPLETED":
        decision = str(meta.get("decision") or "").upper()
        if decision.startswith("PASSED") or "PASSED" in text_summary:
            return "success"
        if decision == "MANUAL_REQUIRED" or "MANUAL_REQUIRED" in text_summary:
            return "progress"
        return "error"

    if event_type == "OTTO_SUBMISSION_RESULT_RECORDED":
        attempt_status = str(meta.get("attemptStatus") or meta.get("status") or "").upper()
        if attempt_status in {"ACCEPTED", "SUCCEEDED", "OK"}:
            return "success"
        if attempt_status in {"REJECTED", "FAILED", "ERROR"}:
            return "error"
        return "progress"

    if event_type == "OTTO_AVAILABILITY_RESULT_RECORDED":
        status = str(meta.get("status") or meta.get("attemptStatus") or "").upper()
        if status in {"ACCEPTED", "SUCCEEDED", "APPLIED"}:
            return "success"
        if status in {"RETRY_WAIT", "UNKNOWN"}:
            return "progress"
        if status in {"REJECTED", "FAILED", "ERROR"} or meta.get("errorCode"):
            return "error"
        if str(meta.get("httpStatus") or "") in {"200", "202"}:
            return "success"
        return "progress"

    if event_type == "OTTO_PROCESSING_RESULT":
        result = str(meta.get("result") or "").upper()
        if result in {"FAILED", "REJECTED", "ERROR"} or meta.get("errorCode"):
            return "error"
        return "success"

    if event_type == "OTTO_MEDIA_UPDATE_PROCESSING":
        result = str(meta.get("result") or "").upper()
        if result in {"FAILED", "REJECTED", "ERROR"} or meta.get("errorCode"):
            return "error"
        if result in {"SUCCEEDED", "OK"}:
            return "success"
        return "progress"

    if event_type == "GTIN_EVIDENCE_REVIEWED":
        decision = str(meta.get("decision") or "").upper()
        if decision in {"APPROVE", "APPROVED"} or "APPROVED" in text_summary:
            return "success"
        return "error"

    return "progress"


def is_important_event(
    event_type: str,
    summary: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> bool:
    """Return True when an event belongs in the content-manager 'important' feed."""
    tone = classify_event_tone(event_type, summary, metadata)
    if tone == "error":
        return True
    if event_type in TECHNICAL_OR_BULK_EVENT_TYPES:
        return False
    if event_type == "OTTO_AVAILABILITY_RESULT_RECORDED" and tone == "success":
        return False
    return True


def _format_iso(value: Any) -> str:
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value)


def _page_info(page: int, page_size: int, total_items: int) -> dict[str, int]:
    return {
        "page": page,
        "pageSize": page_size,
        "totalItems": total_items,
        "totalPages": (total_items + page_size - 1) // page_size if total_items > 0 else 0,
    }


def list_production_events(
    conn: Connection,
    *,
    account: str,
    page: int = 1,
    page_size: int = 50,
    query: str | None = None,
    tone: str | None = None,
    view: str | None = None,
) -> dict[str, Any]:
    """Return enriched production events with resolved product/EAN/batch/error context, visibility mode, and tone counters."""
    normalized_tone = tone.strip().lower() if tone and tone.strip() else None
    if normalized_tone == "all":
        normalized_tone = None
    if normalized_tone is not None and normalized_tone not in VALID_EVENT_TONES:
        raise ValueError(f"Unsupported event tone filter: {normalized_tone}")

    normalized_view = view.strip().lower() if view and view.strip() else "all"
    if normalized_view not in VALID_EVENT_VIEWS:
        raise ValueError(f"Unsupported event view filter: {normalized_view}")

    params: dict[str, Any] = {
        "account": account,
        "uuid_re": UUID_REGEX,
        "limit": page_size,
        "offset": (page - 1) * page_size,
    }

    search_filter = "TRUE"
    if query and query.strip():
        params["query"] = f"%{query.strip()}%"
        search_filter = """(
          summary ILIKE :query
          OR event_type ILIKE :query
          OR entity_id ILIKE :query
          OR metadata_text ILIKE :query
          OR COALESCE(product_title, '') ILIKE :query
          OR COALESCE(source_ean, '') ILIKE :query
          OR COALESCE(new_ean, '') ILIKE :query
          OR COALESCE(target_sku, '') ILIKE :query
          OR COALESCE(factory_name, '') ILIKE :query
          OR COALESCE(batch_name, '') ILIKE :query
        )"""

    view_filter = "is_important = TRUE" if normalized_view == "important" else "TRUE"
    tone_filter = "event_tone = :tone" if normalized_tone is not None else "TRUE"
    if normalized_tone is not None:
        params["tone"] = normalized_tone

    tone_expr = event_tone_sql("ev")
    important_expr = is_important_event_sql("ev")

    enriched_cte = f"""
    WITH enriched AS (
      SELECT
        ev.id,
        ev.account,
        ev.event_type,
        ev.entity_type,
        ev.entity_id,
        ev.summary,
        ev.metadata_json,
        ev.metadata_json::text AS metadata_text,
        ev.created_at,
        {tone_expr} AS event_tone,
        {important_expr} AS is_important,
        COALESCE(
          NULLIF(op.target_title, ''),
          NULLIF(sp.original_title, ''),
          NULLIF(ev.metadata_json->>'title', ''),
          NULLIF(ev.metadata_json->>'productTitle', '')
        ) AS product_title,
        COALESCE(
          NULLIF(el.source_ean, ''),
          NULLIF(ri.source_ean, ''),
          NULLIF(sp.aftercool_ean, ''),
          NULLIF(ce.confirmed_ean, ''),
          NULLIF(ge.ean, ''),
          NULLIF(ev.metadata_json->>'sourceEan', ''),
          NULLIF(ev.metadata_json->>'ean', ''),
          NULLIF(ev.metadata_json->>'selectedEan', '')
        ) AS source_ean,
        COALESCE(
          NULLIF(el.new_ean, ''),
          NULLIF(op.new_ean, ''),
          NULLIF(ev.metadata_json->>'newEan', ''),
          NULLIF(ev.metadata_json->>'targetEan', '')
        ) AS new_ean,
        COALESCE(
          NULLIF(op.target_sku, ''),
          NULLIF(ev.metadata_json->>'targetSku', ''),
          NULLIF(sp.aftercool_sku, ''),
          NULLIF(ce.observed_sku, ''),
          NULLIF(ev.metadata_json->>'sku', '')
        ) AS target_sku,
        COALESCE(
          NULLIF(sp.factory_name, ''),
          NULLIF(rf.name, ''),
          NULLIF(ev.metadata_json->>'factoryName', ''),
          NULLIF(ev.metadata_json->>'factoryId', '')
        ) AS factory_name,
        COALESCE(
          NULLIF(rb.name, ''),
          NULLIF(ir.source_filename, '')
        ) AS batch_name,
        COALESCE(
          NULLIF(op.period, ''),
          NULLIF(rb.period, ''),
          NULLIF(sp.period, ''),
          NULLIF(ev.metadata_json->>'period', '')
        ) AS period,
        NULLIF(ev.metadata_json->>'actor', '') AS actor,
        COALESCE(
          ce.id::text,
          op.candidate_episode_id::text,
          latest_ce.id::text
        ) AS candidate_episode_id,
        NULLIF(sp.image_url, '') AS image_url,
        COALESCE(
          sa.per_sku_results_json,
          qc.result_json
        ) AS error_details_json
      FROM restart_events ev
      LEFT JOIN ean_links el
        ON el.account = ev.account
       AND ev.entity_type = 'EAN_LINK'
       AND el.id = CASE
         WHEN ev.entity_type = 'EAN_LINK' AND ev.entity_id ~ :uuid_re THEN ev.entity_id::uuid
         ELSE NULL
       END
      LEFT JOIN restart_items ri
        ON ri.account = ev.account
       AND ri.id = CASE
         WHEN ev.entity_type = 'RESTART_ITEM' AND ev.entity_id ~ '^[0-9]+$' THEN ev.entity_id::bigint
         WHEN (ev.metadata_json->>'itemId') ~ '^[0-9]+$' THEN (ev.metadata_json->>'itemId')::bigint
         ELSE NULL
       END
      LEFT JOIN candidate_episodes ce
        ON ce.account = ev.account
       AND ev.entity_type = 'CANDIDATE_EPISODE'
       AND ce.id = CASE
         WHEN ev.entity_type = 'CANDIDATE_EPISODE' AND ev.entity_id ~ :uuid_re THEN ev.entity_id::uuid
         ELSE NULL
       END
      LEFT JOIN restart_authorizations ra
        ON ra.account = ev.account
       AND ev.entity_type = 'RESTART_AUTHORIZATION'
       AND ra.id = CASE
         WHEN ev.entity_type = 'RESTART_AUTHORIZATION' AND ev.entity_id ~ :uuid_re THEN ev.entity_id::uuid
         ELSE NULL
       END
      LEFT JOIN gtin_evidence ge
        ON ge.account = ev.account
       AND ev.entity_type = 'GTIN_EVIDENCE'
       AND ge.id = CASE
         WHEN ev.entity_type = 'GTIN_EVIDENCE' AND ev.entity_id ~ :uuid_re THEN ev.entity_id::uuid
         ELSE NULL
       END
      LEFT JOIN import_runs ir
        ON ir.account = ev.account
       AND ev.entity_type = 'IMPORT_RUN'
       AND ir.id = CASE
         WHEN ev.entity_type = 'IMPORT_RUN' AND ev.entity_id ~ :uuid_re THEN ev.entity_id::uuid
         ELSE NULL
       END
      LEFT JOIN restart_operations op
        ON op.account = ev.account
       AND op.id = COALESCE(
         CASE
           WHEN ev.entity_type IN ('RESTART_OPERATION', 'OTTO_PROCESSING_RESULT') AND ev.entity_id ~ :uuid_re THEN ev.entity_id::uuid
           WHEN (ev.metadata_json->>'operationId') ~ :uuid_re THEN (ev.metadata_json->>'operationId')::uuid
           ELSE NULL
         END,
         ri.operation_id,
         el.operation_id,
         ra.consumed_operation_id
       )
      LEFT JOIN LATERAL (
        SELECT ri2.batch_id
        FROM restart_items ri2
        WHERE ri2.account = ev.account
          AND op.id IS NOT NULL
          AND ri2.operation_id = op.id
        ORDER BY ri2.id DESC
        LIMIT 1
      ) op_item ON ri.batch_id IS NULL
      LEFT JOIN restart_batches rb
        ON rb.account = ev.account
       AND rb.id = COALESCE(
         CASE WHEN ev.entity_type = 'RESTART_BATCH' THEN ev.entity_id ELSE NULL END,
         NULLIF(ev.metadata_json->>'batchId', ''),
         ri.batch_id,
         op_item.batch_id
       )
      LEFT JOIN restart_factories rf
        ON rf.account = ev.account
       AND rf.id = rb.factory_id
      LEFT JOIN source_products sp
        ON sp.account = ev.account
       AND sp.id = COALESCE(
         CASE
           WHEN ev.entity_type = 'SOURCE_PRODUCT' AND ev.entity_id ~ :uuid_re THEN ev.entity_id::uuid
           WHEN (ev.metadata_json->>'sourceProductId') ~ :uuid_re THEN (ev.metadata_json->>'sourceProductId')::uuid
           ELSE NULL
         END,
         op.source_product_id,
         el.source_product_id,
         ce.source_product_id,
         ra.source_product_id,
         ge.source_product_id
       )
      LEFT JOIN LATERAL (
        SELECT ce2.id
        FROM candidate_episodes ce2
        WHERE ce2.account = ev.account
          AND ce2.data_scope = 'PRODUCTION'
          AND sp.id IS NOT NULL
          AND ce2.source_product_id = sp.id
        ORDER BY ce2.updated_at DESC, ce2.created_at DESC
        LIMIT 1
      ) latest_ce ON ce.id IS NULL AND op.candidate_episode_id IS NULL
      LEFT JOIN submission_attempts sa
        ON sa.account = ev.account
       AND ev.event_type IN ('OTTO_SUBMISSION_RESULT_RECORDED', 'OTTO_PROCESSING_RESULT', 'OTTO_PROCESSING_NEEDS_REVIEW')
       AND sa.id = CASE
         WHEN (ev.metadata_json->>'attemptId') ~ :uuid_re THEN (ev.metadata_json->>'attemptId')::uuid
         ELSE NULL
       END
      LEFT JOIN qc_results qc
        ON qc.account = ev.account
       AND ev.event_type = 'RESTART_QC_COMPLETED'
       AND qc.id = CASE
         WHEN (ev.metadata_json->>'qcResultId') ~ :uuid_re THEN (ev.metadata_json->>'qcResultId')::uuid
         ELSE NULL
       END
      WHERE ev.account = :account
        AND ev.data_scope = 'PRODUCTION'
    ),
    searched AS (
      SELECT * FROM enriched WHERE {search_filter}
    )
    """

    summary_row = conn.execute(
        text(
            f"""
            {enriched_cte}
            SELECT
              COUNT(*) AS all_count,
              COUNT(*) FILTER (WHERE is_important = TRUE) AS important_count,
              COUNT(*) FILTER (WHERE {view_filter}) AS view_total,
              COUNT(*) FILTER (WHERE {view_filter} AND event_tone = 'success') AS tone_success,
              COUNT(*) FILTER (WHERE {view_filter} AND event_tone = 'error') AS tone_error,
              COUNT(*) FILTER (WHERE {view_filter} AND event_tone = 'progress') AS tone_progress,
              COUNT(*) FILTER (WHERE {view_filter} AND event_tone = 'info') AS tone_info,
              COUNT(*) FILTER (WHERE {view_filter} AND event_tone = 'settings') AS tone_settings
            FROM searched
            """
        ),
        params,
    ).mappings().one()

    all_count = int(summary_row["all_count"] or 0)
    important_count = int(summary_row["important_count"] or 0)
    tone_counts = {
        "all": int(summary_row["view_total"] or 0),
        "success": int(summary_row["tone_success"] or 0),
        "error": int(summary_row["tone_error"] or 0),
        "progress": int(summary_row["tone_progress"] or 0),
        "info": int(summary_row["tone_info"] or 0),
        "settings": int(summary_row["tone_settings"] or 0),
    }

    total = tone_counts[normalized_tone] if normalized_tone is not None else tone_counts["all"]

    rows = conn.execute(
        text(
            f"""
            {enriched_cte}
            SELECT *
            FROM searched
            WHERE {view_filter}
              AND {tone_filter}
            ORDER BY created_at DESC, id DESC
            LIMIT :limit OFFSET :offset
            """
        ),
        params,
    ).mappings().all()

    items: list[dict[str, Any]] = []
    for row in rows:
        metadata = _parse_metadata(row["metadata_json"])
        error_details = _parse_json_any(row["error_details_json"])
        items.append(
            {
                "id": str(row["id"]),
                "account": row["account"],
                "eventType": row["event_type"],
                "entityType": row["entity_type"],
                "entityId": row["entity_id"],
                "summary": row["summary"],
                "metadata": metadata,
                "tone": row["event_tone"] or classify_event_tone(row["event_type"], row["summary"], metadata),
                "important": bool(row["is_important"]),
                "context": {
                    "productTitle": row["product_title"],
                    "sourceEan": row["source_ean"],
                    "newEan": row["new_ean"],
                    "targetSku": row["target_sku"],
                    "factoryName": row["factory_name"],
                    "batchName": row["batch_name"],
                    "period": row["period"],
                    "actor": row["actor"],
                    "candidateEpisodeId": row["candidate_episode_id"],
                    "imageUrl": row["image_url"],
                    "errorDetails": error_details,
                },
                "createdAt": _format_iso(row["created_at"]),
            }
        )

    return {
        "items": items,
        "page": _page_info(page, page_size, total),
        "summary": {
            "allCount": all_count,
            "importantCount": important_count,
            "toneCounts": tone_counts,
        },
    }

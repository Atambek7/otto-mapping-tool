"""Evidence-backed production factory projections for OttoRestart."""

from __future__ import annotations

from datetime import datetime, timezone
import json
from typing import Any, Iterable, Mapping
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.engine import Connection

FACTORY_COVERAGE_MAX_AGE_DAYS = 16


class FactoryError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _check_account(account: str) -> None:
    if account not in {"JV", "XL"}:
        raise FactoryError("INVALID_ACCOUNT", "Account must be JV or XL.")


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)


def _factory_ids_for_run(
    conn: Connection,
    account: str,
    run_id: str,
    *,
    observation_ids: Iterable[Any] | None = None,
) -> list[str]:
    params: dict[str, Any] = {"run_id": run_id, "account": account}
    obs_clause = ""
    if observation_ids is not None:
        ids = [str(value) for value in observation_ids if value]
        if not ids:
            return []
        obs_clause = "AND o.id = ANY(CAST(:observation_ids AS uuid[])) "
        params["observation_ids"] = ids
    values = conn.execute(
        text(
            "SELECT DISTINCT sp.factory_id FROM otto_status_observations o "
            "LEFT JOIN candidate_episodes ce ON ce.account=o.account AND ce.data_scope=o.data_scope "
            "AND ce.observed_sku=o.requested_sku AND ce.episode_state='OPEN' "
            "JOIN source_products sp ON sp.id=COALESCE(o.source_product_id,ce.source_product_id) "
            "AND sp.account=o.account "
            "AND sp.data_scope=o.data_scope "
            "WHERE o.run_id=:run_id AND o.account=:account AND o.data_scope='PRODUCTION' "
            f"{obs_clause}"
            "AND sp.factory_id IS NOT NULL AND btrim(sp.factory_id)<>'' ORDER BY sp.factory_id"
        ),
        params,
    ).scalars()
    return [str(value) for value in values]


def _ensure_production_factories(conn: Connection, account: str, factory_ids: Iterable[str]) -> list[str]:
    ids = sorted({str(value).strip() for value in factory_ids if value and str(value).strip()})
    if not ids:
        return []

    # A name is copied only when all verified source rows agree. Ambiguous
    # source names fall back to the stable factory ID rather than row order.
    conn.execute(
        text(
            "INSERT INTO restart_factories (account, id, name, status, data_scope) "
            "SELECT account, factory_id, "
            "CASE WHEN COUNT(DISTINCT NULLIF(btrim(factory_name),'')) <= 1 "
            "THEN COALESCE(MAX(NULLIF(btrim(factory_name),'')), factory_id) ELSE factory_id END, "
            "'UNKNOWN', 'PRODUCTION' FROM source_products "
            "WHERE account=:account AND data_scope='PRODUCTION' AND factory_id=ANY(:factory_ids) "
            "GROUP BY account, factory_id "
            "ON CONFLICT (account,id,data_scope) DO UPDATE SET name=EXCLUDED.name "
            "WHERE restart_factories.name=restart_factories.id"
        ),
        {"account": account, "factory_ids": ids},
    )
    # Explicit ordering gives concurrent reducers one stable lock order.
    conn.execute(
        text(
            "SELECT id FROM restart_factories WHERE account=:account AND data_scope='PRODUCTION' "
            "AND id=ANY(:factory_ids) ORDER BY id FOR UPDATE"
        ),
        {"account": account, "factory_ids": ids},
    ).all()
    return ids


def _open_episode_sets(conn: Connection, account: str, factory_ids: Iterable[str]) -> dict[str, set[str]]:
    ids = sorted(set(factory_ids))
    result = {factory_id: set() for factory_id in ids}
    if not ids:
        return result
    rows = conn.execute(
        text(
            "SELECT sp.factory_id, ce.id FROM candidate_episodes ce "
            "JOIN source_products sp ON sp.id=ce.source_product_id AND sp.account=ce.account "
            "AND sp.data_scope=ce.data_scope "
            "WHERE ce.account=:account AND ce.data_scope='PRODUCTION' AND ce.episode_state='OPEN' "
            "AND sp.factory_id=ANY(:factory_ids) ORDER BY sp.factory_id, ce.id"
        ),
        {"account": account, "factory_ids": ids},
    ).all()
    for factory_id, episode_id in rows:
        result[str(factory_id)].add(str(episode_id))
    return result


def begin_observation_reduction(
    conn: Connection,
    *,
    account: str,
    run_id: str,
    observation_ids: Iterable[Any] | None = None,
) -> dict[str, set[str]]:
    """Serialize account apply, lock affected factories, and snapshot candidate membership."""
    _check_account(account)
    conn.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:lock_name, 0))"),
        {"lock_name": f"ottorestart-factory-apply:{account}"},
    )
    factory_ids = _factory_ids_for_run(conn, account, run_id, observation_ids=observation_ids)
    _ensure_production_factories(conn, account, factory_ids)
    return _open_episode_sets(conn, account, factory_ids)


def _coverage_is_fresh(row: Mapping[str, Any]) -> bool:
    return bool(row["coverage_fresh"])


def _factory_snapshot(conn: Connection, *, account: str, factory_id: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        text(
            "SELECT ce.id AS episode_id, ce.period, ce.origin, ce.episode_state, "
            "ce.closed_by_observation_id, ce.confirmed_ean, sp.aftercool_ean, "
            "op.id AS operation_id, op.status AS operation_status, op.new_ean, "
            "op.target_sku, op.processing_evidence_event_id, op.online_observation_id, "
            "pe.entity_type AS processing_entity_type, pe.entity_id AS processing_entity_id, "
            "pe.metadata_json AS processing_metadata, pe.created_at AS processing_created_at, "
            "oo.market_place_status AS online_status, oo.requested_sku AS online_requested_sku, "
            "oo.response_sku AS online_response_sku, oo.observed_at AS online_observed_at "
            "FROM candidate_episodes ce JOIN source_products sp "
            "ON sp.id=ce.source_product_id AND sp.account=ce.account AND sp.data_scope=ce.data_scope "
            "LEFT JOIN restart_operations op ON op.candidate_episode_id=ce.id AND op.account=ce.account "
            "AND op.data_scope='PRODUCTION' "
            "LEFT JOIN restart_events pe ON pe.id=op.processing_evidence_event_id AND pe.account=op.account "
            "AND pe.data_scope='PRODUCTION' "
            "LEFT JOIN otto_status_observations oo ON oo.id=op.online_observation_id AND oo.account=op.account "
            "AND oo.data_scope='PRODUCTION' "
            "WHERE ce.account=:account AND ce.data_scope='PRODUCTION' AND sp.factory_id=:factory_id "
            "ORDER BY ce.first_detected_at, ce.id"
        ),
        {"account": account, "factory_id": factory_id},
    ).mappings().all()
    return [dict(row) for row in rows]


def _confirmed_published(row: Mapping[str, Any]) -> bool:
    metadata = row.get("processing_metadata") or {}
    return bool(
        row.get("operation_status") == "PUBLISHED"
        and row.get("processing_evidence_event_id")
        and row.get("online_observation_id")
        and row.get("target_sku")
        and row.get("processing_entity_type") == "OTTO_PROCESSING_RESULT"
        and str(row.get("processing_entity_id")) == str(row.get("operation_id"))
        and metadata.get("result") == "SUCCEEDED"
        and metadata.get("targetSku") == row.get("target_sku")
        and row.get("online_status") == "ONLINE"
        and row.get("online_requested_sku") == row.get("target_sku")
        and row.get("online_response_sku") == row.get("target_sku")
        and row.get("online_observed_at") is not None
        and row.get("processing_created_at") is not None
        and row.get("online_observed_at") >= row.get("processing_created_at")
    )


def _projection(conn: Connection, *, account: str, factory_id: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    row = conn.execute(
        text(
            "SELECT candidate_generation, coverage_confirmed_at, coverage_generation, coverage_run_id, "
            "coverage_evidence_json, last_completed_at, first_completed_at, last_scanned_at, "
            "coverage_confirmed_at >= CURRENT_TIMESTAMP - (:max_age * INTERVAL '1 day') "
            "AND coverage_generation=candidate_generation AS coverage_fresh "
            "FROM restart_factories WHERE account=:account AND id=:factory_id "
            "AND data_scope='PRODUCTION' FOR UPDATE"
        ),
        {"account": account, "factory_id": factory_id, "max_age": FACTORY_COVERAGE_MAX_AGE_DAYS},
    ).mappings().first()
    if row is None:
        raise FactoryError("FACTORY_NOT_FOUND", "No production factory exists for this account and ID.")

    episodes = _factory_snapshot(conn, account=account, factory_id=factory_id)
    active = [episode for episode in episodes if episode["episode_state"] == "OPEN"]
    published = [episode for episode in active if _confirmed_published(episode)]
    unresolved = [episode for episode in active if not _confirmed_published(episode)]
    new_pending = [episode for episode in unresolved if episode["origin"] == "NEW"]
    operation_statuses = [episode["operation_status"] for episode in active if episode["operation_status"]]

    coverage_fresh = _coverage_is_fresh(row)
    if unresolved:
        status = "NOT_COMPLETE"
    elif coverage_fresh:
        status = "COMPLETE"
    else:
        status = "UNKNOWN"

    metrics = {
        "status": status,
        "totalCandidates": len(active),
        "publishedCount": len(published),
        "readyCount": sum(value in {"READY", "QUEUED", "SUBMITTING", "OTTO_PROCESSING", "AWAITING_ONLINE"} for value in operation_statuses),
        "errorCount": sum(value in {"NEEDS_REVIEW", "RECONCILIATION_REQUIRED", "FAILED"} for value in operation_statuses),
        "newCandidatesCount": len(new_pending),
        "period3mCount": sum(episode["period"] == "3M" for episode in active),
        "period12mCount": sum(episode["period"] == "12M" for episode in active),
        "unresolvedCount": len(unresolved),
    }
    metadata = {
        **metrics,
        "candidateGeneration": int(row["candidate_generation"]),
        "coverageGeneration": int(row["coverage_generation"]) if row["coverage_generation"] is not None else None,
        "coverageConfirmedAt": row["coverage_confirmed_at"].isoformat() if row["coverage_confirmed_at"] else None,
        "coverageRunId": str(row["coverage_run_id"]) if row["coverage_run_id"] else None,
        "coverageSource": (row["coverage_evidence_json"] or {}).get("source"),
        "coverageFresh": coverage_fresh,
        "firstCompletedAt": row["first_completed_at"].isoformat() if row["first_completed_at"] else None,
        "lastCompletedAt": row["last_completed_at"].isoformat() if row["last_completed_at"] else None,
        "lastScannedAt": row["last_scanned_at"].isoformat() if row["last_scanned_at"] else None,
        "wasPreviouslyCompleted": bool(row["last_completed_at"] and status == "NOT_COMPLETE"),
    }
    return metadata, episodes


def _store_completion_if_new(
    conn: Connection, *, account: str, factory_id: str, projection: Mapping[str, Any],
    episodes: list[dict[str, Any]],
) -> bool:
    if projection["status"] != "COMPLETE":
        return False

    episode_ids = [str(item["episode_id"]) for item in episodes]
    operation_ids = sorted({str(item["operation_id"]) for item in episodes if item["operation_id"]})
    published_eans = sorted({str(item["new_ean"]) for item in episodes if item["new_ean"] and _confirmed_published(item)})
    evidence = {
        "coverage": {
            "source": projection.get("coverageSource"),
            "confirmedAt": projection.get("coverageConfirmedAt"),
            "runId": projection.get("coverageRunId"),
            "candidateGeneration": projection["candidateGeneration"],
        },
        "episodes": [
            {
                "episodeId": str(item["episode_id"]),
                "state": item["episode_state"],
                "period": item["period"],
                "sourceEan": item["aftercool_ean"] or item["confirmed_ean"],
                "targetSku": item["target_sku"],
                "targetEan": item["new_ean"],
                "operationId": str(item["operation_id"]) if item["operation_id"] else None,
                "operationStatus": item["operation_status"],
                "processingEventId": item["processing_evidence_event_id"],
                "processingEventCreatedAt": item["processing_created_at"],
                "onlineObservationId": str(item["online_observation_id"]) if item["online_observation_id"] else None,
                "onlineObservedAt": item["online_observed_at"],
                "restrictionClearedByObservationId": str(item["closed_by_observation_id"]) if item["closed_by_observation_id"] else None,
                "publishedConfirmed": _confirmed_published(item),
            }
            for item in episodes
        ],
    }
    inserted = conn.execute(
        text(
            "INSERT INTO factory_completion_history "
            "(id, account, factory_id, data_scope, completed_at, candidates_count, published_eans_json, "
            "generation, episode_ids_json, operation_ids_json, evidence_json, created_at) "
            "VALUES (:id, :account, :factory_id, 'PRODUCTION', CURRENT_TIMESTAMP, :candidate_count, "
            "CAST(:eans AS jsonb), :generation, CAST(:episode_ids AS jsonb), CAST(:operation_ids AS jsonb), "
            "CAST(:evidence AS jsonb), CURRENT_TIMESTAMP) "
            "ON CONFLICT (account, factory_id, generation) WHERE data_scope='PRODUCTION' AND generation IS NOT NULL "
            "DO NOTHING RETURNING id"
        ),
        {
            "id": str(uuid4()), "account": account, "factory_id": factory_id,
            "candidate_count": projection["totalCandidates"], "eans": _json(published_eans),
            "generation": projection["candidateGeneration"], "episode_ids": _json(episode_ids),
            "operation_ids": _json(operation_ids), "evidence": _json(evidence),
        },
    ).scalar_one_or_none()
    if inserted is None:
        return False
    conn.execute(
        text(
            "UPDATE restart_factories SET first_completed_at=COALESCE(first_completed_at,CURRENT_TIMESTAMP), "
            "last_completed_at=CURRENT_TIMESTAMP WHERE account=:account AND id=:factory_id "
            "AND data_scope='PRODUCTION'"
        ),
        {"account": account, "factory_id": factory_id},
    )
    return True


def recalculate_factory(conn: Connection, *, account: str, factory_id: str) -> dict[str, Any]:
    """Recalculate and persist a factory projection; never infer coverage from an empty catalog."""
    _check_account(account)
    identity = str(factory_id).strip()
    if not identity:
        raise FactoryError("INVALID_FACTORY_ID", "Factory ID is required.")
    projection, episodes = _projection(conn, account=account, factory_id=identity)
    conn.execute(
        text(
            "UPDATE restart_factories SET status=:status, projection_json=CAST(:projection AS jsonb), "
            "updated_at=CURRENT_TIMESTAMP WHERE account=:account AND id=:factory_id "
            "AND data_scope='PRODUCTION'"
        ),
        {"status": projection["status"], "projection": _json(projection), "account": account, "factory_id": identity},
    )
    completion_recorded = _store_completion_if_new(
        conn, account=account, factory_id=identity, projection=projection, episodes=episodes
    )
    if completion_recorded:
        timestamps = conn.execute(
            text(
                "SELECT first_completed_at,last_completed_at FROM restart_factories "
                "WHERE account=:account AND id=:factory_id AND data_scope='PRODUCTION'"
            ),
            {"account": account, "factory_id": identity},
        ).one()
        projection = {
            **projection,
            "firstCompletedAt": timestamps[0].isoformat() if timestamps[0] else None,
            "lastCompletedAt": timestamps[1].isoformat() if timestamps[1] else None,
        }
        conn.execute(
            text(
                "UPDATE restart_factories SET projection_json=CAST(:projection AS jsonb) "
                "WHERE account=:account AND id=:factory_id AND data_scope='PRODUCTION'"
            ),
            {"projection": _json(projection), "account": account, "factory_id": identity},
        )
    projection = {**projection, "completionRecorded": completion_recorded}
    return {"factoryId": identity, "account": account, **projection}


def record_routed_candidate(
    conn: Connection,
    *,
    account: str,
    factory_id: str,
    factory_name: str | None = None,
    preserve_coverage_if_synced: bool = False,
) -> dict[str, Any]:
    """Attach a newly resolved candidate to its factory and preserve already-synced scan coverage when authorized."""
    _check_account(account)
    identity = str(factory_id or "").strip()
    if not identity:
        raise FactoryError("INVALID_FACTORY_ID", "Factory ID is required.")
    conn.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:lock_name, 0))"),
        {"lock_name": f"ottorestart-factory-apply:{account}"},
    )
    _ensure_production_factories(conn, account, [identity])
    if factory_name and factory_name.strip():
        conn.execute(
            text(
                "UPDATE restart_factories SET name=:name WHERE account=:account AND id=:factory_id "
                "AND data_scope='PRODUCTION' AND (name=id OR name IS NULL OR btrim(name)='')"
            ),
            {"name": factory_name.strip(), "account": account, "factory_id": identity},
        )
    if preserve_coverage_if_synced:
        conn.execute(
            text(
                "UPDATE restart_factories SET candidate_generation=candidate_generation+1, "
                "coverage_generation=CASE WHEN coverage_generation=candidate_generation "
                "THEN candidate_generation+1 ELSE coverage_generation END, "
                "updated_at=CURRENT_TIMESTAMP WHERE account=:account AND id=:factory_id "
                "AND data_scope='PRODUCTION'"
            ),
            {"account": account, "factory_id": identity},
        )
    else:
        conn.execute(
            text(
                "UPDATE restart_factories SET candidate_generation=candidate_generation+1, "
                "updated_at=CURRENT_TIMESTAMP WHERE account=:account AND id=:factory_id "
                "AND data_scope='PRODUCTION'"
            ),
            {"account": account, "factory_id": identity},
        )
    return recalculate_factory(conn, account=account, factory_id=identity)


def finish_observation_reduction(
    conn: Connection, *, account: str, run_id: str, before: Mapping[str, set[str]],
    coverage_refresh_eligible: bool,
) -> list[dict[str, Any]]:
    """Persist generation changes and refresh only already-established, gap-free coverage."""
    factory_ids = sorted(before)
    after = _open_episode_sets(conn, account, factory_ids)
    for factory_id in factory_ids:
        if before.get(factory_id, set()) != after.get(factory_id, set()):
            conn.execute(
                text(
                    "UPDATE restart_factories SET candidate_generation=candidate_generation+1, "
                    "updated_at=CURRENT_TIMESTAMP WHERE account=:account AND id=:factory_id "
                    "AND data_scope='PRODUCTION'"
                ),
                {"account": account, "factory_id": factory_id},
            )

    run = conn.execute(
        text("SELECT run_type, run_state, window_from, cutoff_at FROM import_runs "
             "WHERE id=:run_id AND account=:account AND data_scope='PRODUCTION'"),
        {"run_id": run_id, "account": account},
    ).mappings().one()
    if coverage_refresh_eligible and run["run_type"] == "INCREMENTAL_SCAN" and run["run_state"] == "SUCCEEDED":
        # A delta scan can extend a previously verified baseline only while the
        # old coverage is fresh and the requested window overlaps its proof.
        conn.execute(
            text(
                "UPDATE restart_factories rf SET last_scanned_at=CURRENT_TIMESTAMP, "
                "coverage_generation=rf.candidate_generation, coverage_confirmed_at=CURRENT_TIMESTAMP, "
                "coverage_run_id=:run_id, "
                "coverage_evidence_json=jsonb_set(COALESCE(rf.coverage_evidence_json,'{}'::jsonb), "
                "'{lastIncrementalRun}', jsonb_build_object('runId',CAST(:run_id AS TEXT), "
                "'windowFrom',:window_from,'cutoffAt',:cutoff_at,'appliedAt',CURRENT_TIMESTAMP), true), "
                "updated_at=CURRENT_TIMESTAMP FROM import_runs ir "
                "WHERE rf.account=:account AND rf.data_scope='PRODUCTION' AND ir.id=:run_id "
                "AND ir.account=rf.account AND ir.data_scope=rf.data_scope "
                "AND rf.coverage_confirmed_at >= CURRENT_TIMESTAMP - (:max_age * INTERVAL '1 day') "
                "AND :window_from IS NOT NULL AND :window_from <= rf.coverage_confirmed_at"
            ),
            {"account": account, "run_id": run_id, "window_from": run["window_from"],
             "cutoff_at": run["cutoff_at"], "max_age": FACTORY_COVERAGE_MAX_AGE_DAYS},
        )
        conn.execute(
            text("UPDATE restart_factories SET last_scanned_at=CURRENT_TIMESTAMP "
                 "WHERE account=:account AND data_scope='PRODUCTION'"),
            {"account": account},
        )

    results: list[dict[str, Any]] = []
    for factory_id in factory_ids:
        results.append(recalculate_factory(conn, account=account, factory_id=factory_id))
    return results


def confirm_account_factory_coverage(
    conn: Connection,
    *,
    account: str,
    run_id: str,
    confirmed_at: datetime | None = None,
    actor: str = "operator",
    source: str = "BASELINE_CONFIRMED",
) -> int:
    """Stamp verified account-level coverage onto production factories and recalculate statuses."""
    _check_account(account)
    timestamp = confirmed_at or datetime.now(timezone.utc)
    if timestamp.tzinfo is None:
        timestamp = timestamp.replace(tzinfo=timezone.utc)
    conn.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:lock_name, 0))"),
        {"lock_name": f"ottorestart-factory-apply:{account}"},
    )
    factory_ids = [
        str(value)
        for value in conn.execute(
            text(
                "SELECT id FROM restart_factories "
                "WHERE account=:account AND data_scope='PRODUCTION' "
                "ORDER BY id FOR UPDATE"
            ),
            {"account": account},
        ).scalars().all()
    ]
    if not factory_ids:
        return 0
    evidence = _json(
        {
            "source": source,
            "runId": str(run_id),
            "confirmedBy": actor[:128],
            "confirmedAt": timestamp.isoformat(),
        }
    )
    conn.execute(
        text(
            "UPDATE restart_factories "
            "SET coverage_confirmed_at=:confirmed_at, "
            "    coverage_generation=candidate_generation, "
            "    coverage_run_id=CAST(:run_id AS uuid), "
            "    coverage_evidence_json=CAST(:evidence AS jsonb), "
            "    updated_at=CURRENT_TIMESTAMP "
            "WHERE account=:account AND data_scope='PRODUCTION'"
        ),
        {
            "account": account,
            "confirmed_at": timestamp,
            "run_id": str(run_id),
            "evidence": evidence,
        },
    )
    for factory_id in factory_ids:
        recalculate_factory(conn, account=account, factory_id=factory_id)
    return len(factory_ids)


def set_factories_hidden(
    conn: Connection,
    *,
    account: str,
    factory_ids: Iterable[str],
    hidden: bool,
) -> dict[str, Any]:
    """Hide or restore production factories without altering history or candidate state."""
    _check_account(account)
    ids = sorted({str(value).strip() for value in factory_ids if value and str(value).strip()})
    if not ids:
        raise FactoryError("INVALID_FACTORY_ID", "At least one factory ID is required.")
    updated = [
        str(value)
        for value in conn.execute(
            text(
                "UPDATE restart_factories "
                "SET is_hidden=:hidden, updated_at=CURRENT_TIMESTAMP "
                "WHERE account=:account AND data_scope='PRODUCTION' AND id=ANY(:factory_ids) "
                "RETURNING id"
            ),
            {"account": account, "hidden": bool(hidden), "factory_ids": ids},
        ).scalars().all()
    ]
    if not updated:
        raise FactoryError("FACTORY_NOT_FOUND", "No production factory exists for this account and ID.")
    return {
        "account": account,
        "hidden": bool(hidden),
        "updatedIds": sorted(updated),
        "updatedCount": len(updated),
    }


class FactoryService:
    @staticmethod
    def list_factories(
        conn: Connection,
        account: str,
        status_filter: str | None = None,
        sort_by_new: bool = False,
    ) -> list[dict[str, Any]]:
        _check_account(account)
        rows = conn.execute(
            text(
                "WITH drip_batches AS ("
                "  SELECT b.factory_id, "
                "         BOOL_OR(b.status IN ('ACTIVE', 'SCHEDULED', 'PAUSED')) AS has_open_batch, "
                "         BOOL_OR(b.status = 'COMPLETED') AS has_completed_batch, "
                "         (ARRAY_AGG(b.status ORDER BY CASE b.status "
                "           WHEN 'ACTIVE' THEN 0 WHEN 'SCHEDULED' THEN 1 WHEN 'PAUSED' THEN 2 "
                "           WHEN 'DRAFT' THEN 3 WHEN 'COMPLETED' THEN 4 ELSE 5 END, b.updated_at DESC))[1] AS top_batch_status, "
                "         COALESCE(SUM(bi.open_items), 0) AS drip_open_items, "
                "         COALESCE(SUM(bi.pub_items), 0) AS drip_pub_items, "
                "         COALESCE(SUM(bi.total_items), 0) AS drip_total_items "
                "  FROM restart_batches b "
                "  LEFT JOIN LATERAL ("
                "    SELECT COUNT(*) FILTER (WHERE ri.status NOT IN ('PUBLISHED', 'CANCELLED')) AS open_items, "
                "           COUNT(*) FILTER (WHERE ri.status = 'PUBLISHED') AS pub_items, "
                "           COUNT(*) AS total_items "
                "    FROM restart_items ri "
                "    WHERE ri.batch_id = b.id AND ri.account = b.account AND ri.data_scope = b.data_scope"
                "  ) bi ON TRUE "
                "  WHERE b.account = :account AND b.data_scope = 'PRODUCTION' "
                "    AND b.factory_id IS NOT NULL AND b.status <> 'CANCELLED' "
                "  GROUP BY b.factory_id"
                "), "
                "new_unseen AS ("
                "  SELECT sp.factory_id, COUNT(*) AS new_unseen_count "
                "  FROM candidate_episodes ce "
                "  JOIN source_products sp "
                "    ON sp.id = ce.source_product_id AND sp.account = ce.account AND sp.data_scope = ce.data_scope "
                "  LEFT JOIN restart_operations op "
                "    ON op.account = ce.account AND op.data_scope = 'PRODUCTION' AND op.candidate_episode_id = ce.id "
                "  WHERE ce.account = :account AND ce.data_scope = 'PRODUCTION' AND ce.episode_state = 'OPEN' "
                "    AND ce.origin = 'NEW' "
                "    AND ce.first_detected_at >= CURRENT_TIMESTAMP - INTERVAL '7 days' "
                "    AND ce.seen_at IS NULL "
                "    AND COALESCE(op.status, '') NOT IN ('AWAITING_ONLINE', 'PUBLISHED') "
                "    AND sp.factory_id IS NOT NULL "
                "  GROUP BY sp.factory_id"
                ") "
                "SELECT rf.id, rf.account, rf.name, COALESCE(rf.is_hidden, FALSE) AS is_hidden, "
                "CASE WHEN rf.status='COMPLETE' AND NOT COALESCE(rf.coverage_confirmed_at >= CURRENT_TIMESTAMP "
                "- (:max_age * INTERVAL '1 day') AND rf.coverage_generation=rf.candidate_generation, FALSE) "
                "THEN 'UNKNOWN' ELSE rf.status END AS status, "
                "rf.first_completed_at, rf.last_completed_at, rf.last_scanned_at, "
                "rf.projection_json, rf.candidate_generation, rf.coverage_generation, rf.coverage_confirmed_at, rf.coverage_run_id, "
                "rf.coverage_evidence_json, "
                "COALESCE(rf.coverage_confirmed_at >= CURRENT_TIMESTAMP - (:max_age * INTERVAL '1 day') "
                "AND rf.coverage_generation=rf.candidate_generation, FALSE) AS coverage_fresh, "
                "db.top_batch_status, COALESCE(db.has_open_batch, FALSE) AS has_open_batch, "
                "COALESCE(db.has_completed_batch, FALSE) AS has_completed_batch, "
                "COALESCE(db.drip_open_items, 0) AS drip_open_items, "
                "COALESCE(db.drip_pub_items, 0) AS drip_pub_items, "
                "COALESCE(db.drip_total_items, 0) AS drip_total_items, "
                "COALESCE(nu.new_unseen_count, 0) AS new_unseen_count "
                "FROM restart_factories rf "
                "LEFT JOIN drip_batches db ON db.factory_id = rf.id "
                "LEFT JOIN new_unseen nu ON nu.factory_id = rf.id "
                "WHERE rf.account=:account "
                "AND rf.data_scope='PRODUCTION' ORDER BY rf.name, rf.id"
            ),
            {"account": account, "max_age": FACTORY_COVERAGE_MAX_AGE_DAYS},
        ).mappings().all()
        results = []
        for row in rows:
            projection = row["projection_json"] or {}
            status = row["status"]
            if status_filter and status_filter.upper() != "ALL" and status != status_filter.upper():
                continue
            total_candidates = int(projection.get("totalCandidates", 0))
            published_count = int(projection.get("publishedCount", 0))
            drip_open = int(row.get("drip_open_items") or 0)
            drip_pub = int(row.get("drip_pub_items") or 0)
            drip_total = int(row.get("drip_total_items") or 0)
            new_unseen_count = int(row.get("new_unseen_count") or 0)
            has_active_drip = bool(row.get("has_open_batch")) and (drip_total == 0 or drip_open > 0)
            drip_completed = bool(
                (not has_active_drip)
                and (
                    (drip_total > 0 and drip_open == 0 and drip_pub > 0)
                    or bool(row.get("has_completed_batch"))
                )
            )
            is_complete = status == "COMPLETE" and (total_candidates == 0 or published_count >= total_candidates)
            touched = bool(drip_total > 0 or published_count > 0 or has_active_drip or drip_completed)
            if has_active_drip:
                work_tier = 3
            elif new_unseen_count > 0:
                work_tier = 0
            elif is_complete:
                work_tier = 3
            elif not touched:
                work_tier = 1
            else:
                work_tier = 2
            result = {
                "id": str(row["id"]), "account": account, "name": row["name"], "status": status,
                "isHidden": bool(row["is_hidden"]),
                "hasActiveDrip": has_active_drip,
                "dripStatus": row.get("top_batch_status"),
                "dripCompleted": drip_completed,
                "dripPublishedCount": drip_pub,
                "dripTotalCount": drip_total,
                "touched": touched,
                "workTier": work_tier,
                "totalCandidates": total_candidates,
                "publishedCount": published_count,
                "readyCount": int(projection.get("readyCount", 0)),
                "errorCount": int(projection.get("errorCount", 0)),
                "newCandidatesCount": new_unseen_count,
                "period3mCount": int(projection.get("period3mCount", 0)),
                "period12mCount": int(projection.get("period12mCount", 0)),
                "unresolvedCount": int(projection.get("unresolvedCount", 0)),
                "firstCompletedAt": row["first_completed_at"].isoformat() if row["first_completed_at"] else None,
                "lastCompletedAt": row["last_completed_at"].isoformat() if row["last_completed_at"] else None,
                "lastScannedAt": row["last_scanned_at"].isoformat() if row["last_scanned_at"] else None,
                "wasPreviouslyCompleted": bool(row["last_completed_at"] and status == "NOT_COMPLETE"),
                "candidateGeneration": int(row["candidate_generation"]),
                "coverageGeneration": int(row["coverage_generation"]) if row["coverage_generation"] is not None else None,
                "coverageConfirmedAt": row["coverage_confirmed_at"].isoformat() if row["coverage_confirmed_at"] else None,
                "coverageRunId": str(row["coverage_run_id"]) if row["coverage_run_id"] else None,
                "coverageSource": (row["coverage_evidence_json"] or {}).get("source"),
                "coverageFresh": bool(row["coverage_fresh"]),
            }
            results.append(result)
        if sort_by_new:
            results.sort(key=lambda item: (item["newCandidatesCount"] > 0, item["newCandidatesCount"], item["totalCandidates"]), reverse=True)
        return results

    @staticmethod
    def get_completion_history(conn: Connection, account: str, factory_id: str) -> list[dict[str, Any]]:
        _check_account(account)
        rows = conn.execute(
            text(
                "SELECT id, completed_at, candidates_count, published_eans_json, generation, "
                "episode_ids_json, operation_ids_json, evidence_json FROM factory_completion_history "
                "WHERE account=:account AND factory_id=:factory_id AND data_scope='PRODUCTION' "
                "ORDER BY completed_at DESC,id"
            ),
            {"account": account, "factory_id": factory_id},
        ).mappings().all()
        return [
            {
                "id": str(row["id"]), "completedAt": row["completed_at"].isoformat(),
                "candidatesCount": int(row["candidates_count"] or 0),
                "publishedEans": row["published_eans_json"] if isinstance(row["published_eans_json"], list) else json.loads(row["published_eans_json"] or "[]"),
                "generation": row["generation"],
                "episodeIds": row["episode_ids_json"] if isinstance(row["episode_ids_json"], list) else json.loads(row["episode_ids_json"] or "[]"),
                "operationIds": row["operation_ids_json"] if isinstance(row["operation_ids_json"], list) else json.loads(row["operation_ids_json"] or "[]"),
                "evidence": row["evidence_json"] or {},
            }
            for row in rows
        ]

    @staticmethod
    def get_work_monitor(conn: Connection, account: str) -> dict[str, Any]:
        """Account-scoped projection of Afterbuy factories (plus OTTO Direct) with started work."""
        _check_account(account)
        now_utc = datetime.now(timezone.utc)

        def _compute_current_day(local_start_date: Any, total_days: Any) -> int | None:
            if not local_start_date or not total_days:
                return None
            try:
                total = int(total_days)
                if total <= 0:
                    return None
                today = now_utc.date()
                delta = (today - local_start_date).days + 1
                return max(1, min(total, delta))
            except Exception:
                return None

        def _max_iso(*values: Any) -> str | None:
            valid = [v for v in values if v is not None]
            if not valid:
                return None
            best = max(valid)
            return best.isoformat() if hasattr(best, "isoformat") else str(best)

        def _build_item(
            *,
            item_id: str,
            source_type: str,
            name: str,
            factory_status: str,
            is_hidden: bool,
            total_candidates: int,
            published_count: int,
            ready_count: int,
            error_count: int,
            period_3m: int,
            period_12m: int,
            edited_count: int,
            ean_assigned_count: int,
            batch_id: str | None,
            batch_status: str | None,
            batch_name: str | None,
            batch_total_days: int | None,
            batch_local_start_date: Any,
            batch_daily_time: Any,
            batch_timezone: str | None,
            batch_item_count: int,
            drip_queued_count: int,
            drip_published_count: int,
            drip_failed_count: int,
            last_activity_at: str | None,
        ) -> dict[str, Any]:
            unresolved = max(0, total_candidates - published_count)
            total_errors = error_count + drip_failed_count
            if batch_status == "ACTIVE":
                work_stage = "ACTIVE_DRIP"
            elif batch_status == "PAUSED":
                work_stage = "PAUSED_DRIP"
            elif factory_status == "COMPLETE" or (
                batch_status == "COMPLETED" and total_candidates > 0 and unresolved == 0
            ):
                work_stage = "COMPLETED"
            else:
                work_stage = "PREPARATION"

            daily_time_str = None
            if batch_daily_time is not None:
                daily_time_str = (
                    batch_daily_time.strftime("%H:%M")
                    if hasattr(batch_daily_time, "strftime")
                    else str(batch_daily_time)[:5]
                )

            progress_pct = (
                round((published_count / total_candidates) * 100, 1)
                if total_candidates > 0
                else (100.0 if work_stage == "COMPLETED" else 0.0)
            )

            return {
                "id": item_id,
                "account": account,
                "sourceType": source_type,
                "name": name,
                "factoryStatus": factory_status,
                "workStage": work_stage,
                "isHidden": is_hidden,
                "hasErrors": total_errors > 0,
                "totalCandidates": total_candidates,
                "publishedCount": published_count,
                "unresolvedCount": unresolved,
                "readyCount": ready_count,
                "errorCount": error_count,
                "editedCount": edited_count,
                "eanAssignedCount": ean_assigned_count,
                "period3mCount": period_3m,
                "period12mCount": period_12m,
                "progressPercent": progress_pct,
                "drip": (
                    {
                        "batchId": str(batch_id),
                        "status": str(batch_status),
                        "name": batch_name,
                        "totalDays": int(batch_total_days) if batch_total_days else None,
                        "currentDay": _compute_current_day(batch_local_start_date, batch_total_days),
                        "dailyTime": daily_time_str,
                        "timezone": batch_timezone,
                        "itemCount": int(batch_item_count or 0),
                        "queuedCount": int(drip_queued_count or 0),
                        "publishedCount": int(drip_published_count or 0),
                        "failedCount": int(drip_failed_count or 0),
                    }
                    if batch_id and batch_status
                    else None
                ),
                "lastActivityAt": last_activity_at,
            }

        factory_rows = conn.execute(
            text(
                "WITH ep_agg AS ("
                "  SELECT sp.factory_id, "
                "         COUNT(*) AS open_candidates, "
                "         COUNT(*) FILTER (WHERE ce.period = '3M') AS period_3m, "
                "         COUNT(*) FILTER (WHERE ce.period = '12M') AS period_12m "
                "  FROM candidate_episodes ce "
                "  JOIN source_products sp ON sp.id = ce.source_product_id "
                "    AND sp.account = ce.account AND sp.data_scope = ce.data_scope "
                "  WHERE ce.account = :account AND ce.data_scope = 'PRODUCTION' "
                "    AND ce.episode_state = 'OPEN' "
                "    AND sp.factory_id IS NOT NULL AND btrim(sp.factory_id) <> '' "
                "  GROUP BY sp.factory_id"
                "), "
                "ops_agg AS ("
                "  SELECT sp.factory_id, "
                "         COUNT(*) AS ops_count, "
                "         COUNT(*) FILTER (WHERE op.status = 'PUBLISHED') AS published_ops, "
                "         COUNT(*) FILTER (WHERE op.status IN ('READY', 'QUEUED', 'SUBMITTING', 'OTTO_PROCESSING', 'AWAITING_ONLINE')) AS ready_ops, "
                "         COUNT(*) FILTER (WHERE op.status IN ('NEEDS_REVIEW', 'RECONCILIATION_REQUIRED', 'FAILED')) AS error_ops, "
                "         MAX(op.updated_at) AS last_op_at "
                "  FROM restart_operations op "
                "  JOIN source_products sp ON sp.id = op.source_product_id "
                "    AND sp.account = op.account AND sp.data_scope = op.data_scope "
                "  WHERE op.account = :account AND op.data_scope = 'PRODUCTION' "
                "    AND sp.factory_id IS NOT NULL AND btrim(sp.factory_id) <> '' "
                "  GROUP BY sp.factory_id"
                "), "
                "edits_agg AS ("
                "  SELECT sp.factory_id, "
                "         COUNT(DISTINCT pe.candidate_episode_id) AS edited_count, "
                "         MAX(pe.updated_at) AS last_edit_at "
                "  FROM restart_product_edits pe "
                "  JOIN candidate_episodes ce ON ce.id = pe.candidate_episode_id "
                "    AND ce.account = pe.account AND ce.data_scope = pe.data_scope "
                "  JOIN source_products sp ON sp.id = ce.source_product_id "
                "    AND sp.account = ce.account AND sp.data_scope = ce.data_scope "
                "  WHERE pe.account = :account AND pe.data_scope = 'PRODUCTION' "
                "    AND sp.factory_id IS NOT NULL AND btrim(sp.factory_id) <> '' "
                "  GROUP BY sp.factory_id"
                "), "
                "ean_agg AS ("
                "  SELECT sp.factory_id, "
                "         COUNT(DISTINCT el.source_product_id) AS ean_assigned_count, "
                "         MAX(el.updated_at) AS last_ean_at "
                "  FROM ean_links el "
                "  JOIN source_products sp ON sp.id = el.source_product_id "
                "    AND sp.account = el.account AND sp.data_scope = el.data_scope "
                "  WHERE el.account = :account AND el.data_scope = 'PRODUCTION' "
                "    AND el.deactivated_at IS NULL "
                "    AND sp.factory_id IS NOT NULL AND btrim(sp.factory_id) <> '' "
                "  GROUP BY sp.factory_id"
                "), "
                "top_batch AS ("
                "  SELECT DISTINCT ON (b.factory_id) "
                "         b.factory_id, b.id AS batch_id, b.status AS batch_status, b.name AS batch_name, "
                "         b.total_days, b.local_start_date, b.daily_time, b.timezone_name, "
                "         b.item_count AS batch_item_count, b.updated_at AS last_batch_at "
                "  FROM restart_batches b "
                "  WHERE b.account = :account AND b.data_scope = 'PRODUCTION' "
                "    AND b.factory_id IS NOT NULL AND btrim(b.factory_id) <> '' "
                "    AND b.status <> 'CANCELLED' "
                "  ORDER BY b.factory_id, "
                "    CASE b.status "
                "      WHEN 'ACTIVE' THEN 0 "
                "      WHEN 'PAUSED' THEN 1 "
                "      WHEN 'SCHEDULED' THEN 2 "
                "      WHEN 'DRAFT' THEN 3 "
                "      WHEN 'COMPLETED' THEN 4 "
                "      ELSE 5 "
                "    END, "
                "    b.updated_at DESC"
                "), "
                "batch_items AS ("
                "  SELECT ri.batch_id, "
                "         COUNT(*) FILTER (WHERE ri.status IN ('PREPARING', 'SCHEDULED', 'READY_TO_SUBMIT', 'SUBMITTING', 'OTTO_PROCESSING', 'AWAITING_ONLINE')) AS drip_queued_count, "
                "         COUNT(*) FILTER (WHERE ri.status = 'PUBLISHED') AS drip_published_count, "
                "         COUNT(*) FILTER (WHERE ri.status IN ('FAILED', 'NEEDS_REVIEW')) AS drip_failed_count "
                "  FROM restart_items ri "
                "  JOIN top_batch tb ON tb.batch_id = ri.batch_id "
                "  WHERE ri.account = :account AND ri.data_scope = 'PRODUCTION' "
                "  GROUP BY ri.batch_id"
                ") "
                "SELECT rf.id, rf.name, COALESCE(rf.is_hidden, FALSE) AS is_hidden, "
                "       CASE WHEN rf.status = 'COMPLETE' AND NOT COALESCE(rf.coverage_confirmed_at >= CURRENT_TIMESTAMP "
                "            - (:max_age * INTERVAL '1 day') AND rf.coverage_generation = rf.candidate_generation, FALSE) "
                "            THEN 'UNKNOWN' ELSE rf.status END AS factory_status, "
                "       rf.projection_json, rf.last_completed_at, "
                "       COALESCE(ep.open_candidates, 0) AS open_candidates, "
                "       COALESCE(ep.period_3m, 0) AS period_3m, "
                "       COALESCE(ep.period_12m, 0) AS period_12m, "
                "       COALESCE(o.ops_count, 0) AS ops_count, "
                "       COALESCE(o.published_ops, 0) AS published_ops, "
                "       COALESCE(o.ready_ops, 0) AS ready_ops, "
                "       COALESCE(o.error_ops, 0) AS error_ops, "
                "       o.last_op_at, "
                "       COALESCE(e.edited_count, 0) AS edited_count, e.last_edit_at, "
                "       COALESCE(el.ean_assigned_count, 0) AS ean_assigned_count, el.last_ean_at, "
                "       tb.batch_id, tb.batch_status, tb.batch_name, tb.total_days, tb.local_start_date, "
                "       tb.daily_time, tb.timezone_name, COALESCE(tb.batch_item_count, 0) AS batch_item_count, "
                "       tb.last_batch_at, "
                "       COALESCE(bi.drip_queued_count, 0) AS drip_queued_count, "
                "       COALESCE(bi.drip_published_count, 0) AS drip_published_count, "
                "       COALESCE(bi.drip_failed_count, 0) AS drip_failed_count "
                "FROM restart_factories rf "
                "LEFT JOIN ep_agg ep ON ep.factory_id = rf.id "
                "LEFT JOIN ops_agg o ON o.factory_id = rf.id "
                "LEFT JOIN edits_agg e ON e.factory_id = rf.id "
                "LEFT JOIN ean_agg el ON el.factory_id = rf.id "
                "LEFT JOIN top_batch tb ON tb.factory_id = rf.id "
                "LEFT JOIN batch_items bi ON bi.batch_id = tb.batch_id "
                "WHERE rf.account = :account AND rf.data_scope = 'PRODUCTION' "
                "  AND (tb.batch_id IS NOT NULL OR COALESCE(o.ops_count, 0) > 0 "
                "       OR COALESCE(e.edited_count, 0) > 0 OR COALESCE(el.ean_assigned_count, 0) > 0) "
                "  AND (NOT COALESCE(rf.is_hidden, FALSE) OR tb.batch_status IN ('ACTIVE', 'PAUSED'))"
            ),
            {"account": account, "max_age": FACTORY_COVERAGE_MAX_AGE_DAYS},
        ).mappings().all()

        items: list[dict[str, Any]] = []
        for row in factory_rows:
            projection = row["projection_json"] or {}
            total_candidates = int(row["open_candidates"] or projection.get("totalCandidates") or 0)
            published_count = max(int(projection.get("publishedCount") or 0), int(row["published_ops"] or 0))
            ready_count = max(int(projection.get("readyCount") or 0), int(row["ready_ops"] or 0))
            error_count = max(int(projection.get("errorCount") or 0), int(row["error_ops"] or 0))
            items.append(
                _build_item(
                    item_id=str(row["id"]),
                    source_type="AFTERBUY",
                    name=str(row["name"] or row["id"]),
                    factory_status=str(row["factory_status"] or "UNKNOWN"),
                    is_hidden=bool(row["is_hidden"]),
                    total_candidates=total_candidates,
                    published_count=published_count,
                    ready_count=ready_count,
                    error_count=error_count,
                    period_3m=int(row["period_3m"] or projection.get("period3mCount") or 0),
                    period_12m=int(row["period_12m"] or projection.get("period12mCount") or 0),
                    edited_count=int(row["edited_count"] or 0),
                    ean_assigned_count=int(row["ean_assigned_count"] or 0),
                    batch_id=row["batch_id"],
                    batch_status=row["batch_status"],
                    batch_name=row["batch_name"],
                    batch_total_days=row["total_days"],
                    batch_local_start_date=row["local_start_date"],
                    batch_daily_time=row["daily_time"],
                    batch_timezone=row["timezone_name"],
                    batch_item_count=int(row["batch_item_count"] or 0),
                    drip_queued_count=int(row["drip_queued_count"] or 0),
                    drip_published_count=int(row["drip_published_count"] or 0),
                    drip_failed_count=int(row["drip_failed_count"] or 0),
                    last_activity_at=_max_iso(
                        row["last_batch_at"],
                        row["last_op_at"],
                        row["last_edit_at"],
                        row["last_ean_at"],
                        row["last_completed_at"],
                    ),
                )
            )

        # Include OTTO_DIRECT catalog as a dedicated row if any work has started there.
        direct_row = conn.execute(
            text(
                "WITH ep AS ("
                "  SELECT COUNT(*) AS open_candidates, "
                "         COUNT(*) FILTER (WHERE ce.period = '3M') AS period_3m, "
                "         COUNT(*) FILTER (WHERE ce.period = '12M') AS period_12m "
                "  FROM candidate_episodes ce "
                "  JOIN source_products sp ON sp.id = ce.source_product_id "
                "    AND sp.account = ce.account AND sp.data_scope = ce.data_scope "
                "  WHERE ce.account = :account AND ce.data_scope = 'PRODUCTION' "
                "    AND ce.episode_state = 'OPEN' AND sp.source_type = 'OTTO_DIRECT'"
                "), "
                "ops AS ("
                "  SELECT COUNT(*) AS ops_count, "
                "         COUNT(*) FILTER (WHERE op.status = 'PUBLISHED') AS published_ops, "
                "         COUNT(*) FILTER (WHERE op.status IN ('READY', 'QUEUED', 'SUBMITTING', 'OTTO_PROCESSING', 'AWAITING_ONLINE')) AS ready_ops, "
                "         COUNT(*) FILTER (WHERE op.status IN ('NEEDS_REVIEW', 'RECONCILIATION_REQUIRED', 'FAILED')) AS error_ops, "
                "         MAX(op.updated_at) AS last_op_at "
                "  FROM restart_operations op "
                "  JOIN source_products sp ON sp.id = op.source_product_id "
                "    AND sp.account = op.account AND sp.data_scope = op.data_scope "
                "  WHERE op.account = :account AND op.data_scope = 'PRODUCTION' "
                "    AND sp.source_type = 'OTTO_DIRECT'"
                "), "
                "ed AS ("
                "  SELECT COUNT(DISTINCT pe.candidate_episode_id) AS edited_count, "
                "         MAX(pe.updated_at) AS last_edit_at "
                "  FROM restart_product_edits pe "
                "  JOIN candidate_episodes ce ON ce.id = pe.candidate_episode_id "
                "    AND ce.account = pe.account AND ce.data_scope = pe.data_scope "
                "  JOIN source_products sp ON sp.id = ce.source_product_id "
                "    AND sp.account = ce.account AND sp.data_scope = ce.data_scope "
                "  WHERE pe.account = :account AND pe.data_scope = 'PRODUCTION' "
                "    AND sp.source_type = 'OTTO_DIRECT'"
                "), "
                "el AS ("
                "  SELECT COUNT(DISTINCT el.source_product_id) AS ean_assigned_count, "
                "         MAX(el.updated_at) AS last_ean_at "
                "  FROM ean_links el "
                "  JOIN source_products sp ON sp.id = el.source_product_id "
                "    AND sp.account = el.account AND sp.data_scope = el.data_scope "
                "  WHERE el.account = :account AND el.data_scope = 'PRODUCTION' "
                "    AND el.deactivated_at IS NULL AND sp.source_type = 'OTTO_DIRECT'"
                "), "
                "tb AS ("
                "  SELECT b.id AS batch_id, b.status AS batch_status, b.name AS batch_name, "
                "         b.total_days, b.local_start_date, b.daily_time, b.timezone_name, "
                "         b.item_count AS batch_item_count, b.updated_at AS last_batch_at "
                "  FROM restart_batches b "
                "  WHERE b.account = :account AND b.data_scope = 'PRODUCTION' "
                "    AND (b.factory_id IS NULL OR btrim(b.factory_id) = '') "
                "    AND b.status <> 'CANCELLED' "
                "  ORDER BY CASE b.status "
                "      WHEN 'ACTIVE' THEN 0 WHEN 'PAUSED' THEN 1 WHEN 'SCHEDULED' THEN 2 "
                "      WHEN 'DRAFT' THEN 3 WHEN 'COMPLETED' THEN 4 ELSE 5 END, "
                "    b.updated_at DESC "
                "  LIMIT 1"
                "), "
                "bi AS ("
                "  SELECT COUNT(*) FILTER (WHERE ri.status IN ('PREPARING', 'SCHEDULED', 'READY_TO_SUBMIT', 'SUBMITTING', 'OTTO_PROCESSING', 'AWAITING_ONLINE')) AS drip_queued_count, "
                "         COUNT(*) FILTER (WHERE ri.status = 'PUBLISHED') AS drip_published_count, "
                "         COUNT(*) FILTER (WHERE ri.status IN ('FAILED', 'NEEDS_REVIEW')) AS drip_failed_count "
                "  FROM restart_items ri "
                "  JOIN tb ON tb.batch_id = ri.batch_id "
                "  WHERE ri.account = :account AND ri.data_scope = 'PRODUCTION'"
                ") "
                "SELECT ep.open_candidates, ep.period_3m, ep.period_12m, "
                "       ops.ops_count, ops.published_ops, ops.ready_ops, ops.error_ops, ops.last_op_at, "
                "       ed.edited_count, ed.last_edit_at, "
                "       el.ean_assigned_count, el.last_ean_at, "
                "       tb.batch_id, tb.batch_status, tb.batch_name, tb.total_days, tb.local_start_date, "
                "       tb.daily_time, tb.timezone_name, COALESCE(tb.batch_item_count, 0) AS batch_item_count, "
                "       tb.last_batch_at, "
                "       COALESCE(bi.drip_queued_count, 0) AS drip_queued_count, "
                "       COALESCE(bi.drip_published_count, 0) AS drip_published_count, "
                "       COALESCE(bi.drip_failed_count, 0) AS drip_failed_count "
                "FROM ep, ops, ed, el "
                "LEFT JOIN tb ON TRUE "
                "LEFT JOIN bi ON TRUE"
            ),
            {"account": account},
        ).mappings().first()

        if direct_row and (
            direct_row["batch_id"] is not None
            or int(direct_row["ops_count"] or 0) > 0
            or int(direct_row["edited_count"] or 0) > 0
            or int(direct_row["ean_assigned_count"] or 0) > 0
        ):
            direct_total = int(direct_row["open_candidates"] or 0)
            direct_pub = int(direct_row["published_ops"] or 0)
            items.append(
                _build_item(
                    item_id="direct-otto",
                    source_type="OTTO_DIRECT",
                    name="Товары напрямую из OTTO",
                    factory_status="COMPLETE" if (direct_total > 0 and direct_pub >= direct_total) else "NOT_COMPLETE",
                    is_hidden=False,
                    total_candidates=direct_total,
                    published_count=direct_pub,
                    ready_count=int(direct_row["ready_ops"] or 0),
                    error_count=int(direct_row["error_ops"] or 0),
                    period_3m=int(direct_row["period_3m"] or 0),
                    period_12m=int(direct_row["period_12m"] or 0),
                    edited_count=int(direct_row["edited_count"] or 0),
                    ean_assigned_count=int(direct_row["ean_assigned_count"] or 0),
                    batch_id=direct_row["batch_id"],
                    batch_status=direct_row["batch_status"],
                    batch_name=direct_row["batch_name"],
                    batch_total_days=direct_row["total_days"],
                    batch_local_start_date=direct_row["local_start_date"],
                    batch_daily_time=direct_row["daily_time"],
                    batch_timezone=direct_row["timezone_name"],
                    batch_item_count=int(direct_row["batch_item_count"] or 0),
                    drip_queued_count=int(direct_row["drip_queued_count"] or 0),
                    drip_published_count=int(direct_row["drip_published_count"] or 0),
                    drip_failed_count=int(direct_row["drip_failed_count"] or 0),
                    last_activity_at=_max_iso(
                        direct_row["last_batch_at"],
                        direct_row["last_op_at"],
                        direct_row["last_edit_at"],
                        direct_row["last_ean_at"],
                    ),
                )
            )

        stage_rank = {"ACTIVE_DRIP": 0, "PAUSED_DRIP": 1, "PREPARATION": 3, "COMPLETED": 4}
        items.sort(
            key=lambda item: (
                2 if (item["workStage"] == "PREPARATION" and item["hasErrors"]) else stage_rank.get(item["workStage"], 5),
                -(datetime.fromisoformat(item["lastActivityAt"]).timestamp()) if item["lastActivityAt"] else 0.0,
                item["name"].lower(),
            )
        )

        return {
            "account": account,
            "generatedAt": now_utc.isoformat(),
            "summary": {
                "totalInWork": len(items),
                "activeDripCount": sum(1 for item in items if item["workStage"] == "ACTIVE_DRIP"),
                "pausedDripCount": sum(1 for item in items if item["workStage"] == "PAUSED_DRIP"),
                "preparationCount": sum(1 for item in items if item["workStage"] == "PREPARATION"),
                "withErrorsCount": sum(1 for item in items if item["hasErrors"]),
                "completedCount": sum(1 for item in items if item["workStage"] == "COMPLETED"),
                "totalPublished": sum(item["publishedCount"] for item in items),
                "totalCandidates": sum(item["totalCandidates"] for item in items),
            },
            "items": items,
        }

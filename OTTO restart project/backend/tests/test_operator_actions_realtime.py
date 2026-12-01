from __future__ import annotations

import asyncio
import json
import os
import unittest
import uuid

from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from migration_runner import upgrade
from services.product_catalog_service import (
    ProductCatalogError,
    get_product,
    list_products,
    mark_candidates_action,
)
from services.realtime_hub import RealtimeEventHub


class RealtimeHubTests(unittest.TestCase):
    def test_account_scoped_publish_and_subscribe(self) -> None:
        async def run() -> None:
            hub = RealtimeEventHub(heartbeat_seconds=0.5)
            hub.bind_loop(asyncio.get_running_loop())

            jv_gen = hub.subscribe("JV")
            xl_gen = hub.subscribe("XL")

            jv_first = await jv_gen.__anext__()
            xl_first = await xl_gen.__anext__()
            self.assertIn("event: connected", jv_first)
            self.assertIn('"JV"', jv_first)
            self.assertIn('"XL"', xl_first)
            self.assertEqual(hub.subscriber_count("JV"), 1)
            self.assertEqual(hub.subscriber_count("XL"), 1)

            delivered = hub.publish(
                "JV",
                "product_action_marked",
                {"account": "JV", "action": "defaults", "candidateIds": ["id-1"]},
            )
            self.assertEqual(delivered, 1)

            jv_msg = await asyncio.wait_for(jv_gen.__anext__(), timeout=1.0)
            self.assertIn("event: product_action_marked", jv_msg)
            data_line = [line for line in jv_msg.splitlines() if line.startswith("data: ")][0]
            payload = json.loads(data_line[6:])
            self.assertEqual(payload["action"], "defaults")
            self.assertEqual(payload["candidateIds"], ["id-1"])

            # XL must NOT receive JV's event; it should only emit keepalive on timeout.
            xl_next = await asyncio.wait_for(xl_gen.__anext__(), timeout=1.0)
            self.assertEqual(xl_next, ": keepalive\n\n")

            await jv_gen.aclose()
            await xl_gen.aclose()
            self.assertEqual(hub.subscriber_count(), 0)

        asyncio.run(run())


class OperatorActionsPostgresTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        raw_url = os.environ.get("OTTORESTART_TEST_DATABASE_URL", "").strip()
        if not raw_url:
            raise unittest.SkipTest("Set OTTORESTART_TEST_DATABASE_URL for operator actions PG tests.")
        cls.base_url = make_url(raw_url)
        cls.db_name = f"otto_op_actions_{uuid.uuid4().hex[:8]}"
        cls.admin_engine = create_engine(
            cls.base_url.set(database="postgres"),
            pool_pre_ping=True,
            isolation_level="AUTOCOMMIT",
        )
        with cls.admin_engine.connect() as conn:
            conn.execute(text(f'CREATE DATABASE "{cls.db_name}"'))
        cls.engine = create_engine(cls.base_url.set(database=cls.db_name), pool_pre_ping=True)
        upgrade(cls.engine)

    @classmethod
    def tearDownClass(cls) -> None:
        if hasattr(cls, "engine"):
            cls.engine.dispose()
        if hasattr(cls, "admin_engine"):
            with cls.admin_engine.connect() as conn:
                conn.execute(
                    text(
                        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                        "WHERE datname=:db AND pid<>pg_backend_pid()"
                    ),
                    {"db": cls.db_name},
                )
                conn.execute(text(f'DROP DATABASE IF EXISTS "{cls.db_name}"'))
            cls.admin_engine.dispose()

    def _seed_episode(self, conn, *, account: str, sku: str) -> str:
        run_id = str(uuid.uuid4())
        source_id = str(uuid.uuid4())
        obs_id = str(uuid.uuid4())
        ep_id = str(uuid.uuid4())
        conn.execute(
            text(
                "INSERT INTO import_runs(id,account,source_filename,total_rows,status,data_scope,run_type,run_mode,run_state,started_at,finished_at) "
                "VALUES (:id,:account,'direct.json',1,'COMPLETED','PRODUCTION','FILE_IMPORT','BASELINE','SUCCEEDED',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"
            ),
            {"id": run_id, "account": account},
        )
        conn.execute(
            text(
                "INSERT INTO source_products(id,account,data_scope,source_type,aftercool_sku,aftercool_ean,original_title,category,attributes_json) "
                "VALUES (:id,:account,'PRODUCTION','OTTO_DIRECT',:sku,:sku,'Test Sofa','Sofa','{}'::jsonb)"
            ),
            {"id": source_id, "account": account, "sku": sku},
        )
        conn.execute(
            text(
                "INSERT INTO otto_status_observations(id,run_id,account,data_scope,sequence_no,requested_sku,response_sku,source_product_id,confirmed_ean,http_status,classification,period,reason,status,market_place_status,active,errors_json,error_codes_json,error_titles_json,unknown_codes_json,response_json,response_hash,reduction_status) "
                "VALUES (:id,:run_id,:account,'PRODUCTION',1,:sku,:sku,:source_id,:sku,200,'EXACT_CODE','3M','602016 - Nonseller','REJECTED','INACTIVE',FALSE,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'{}'::jsonb,'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','OPENED')"
            ),
            {"id": obs_id, "account": account, "run_id": run_id, "sku": sku, "source_id": source_id},
        )
        conn.execute(
            text(
                "INSERT INTO candidate_episodes(id,account,data_scope,observed_sku,canonical_identity,source_product_id,confirmed_ean,period,classification,origin,first_observation_id,last_observation_id,last_response_hash) "
                "VALUES (:id,:account,'PRODUCTION',:sku,:sku,:source_id,:sku,'3M','EXACT_CODE','BASELINE',:obs_id,:obs_id,'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')"
            ),
            {"id": ep_id, "account": account, "sku": sku, "source_id": source_id, "obs_id": obs_id},
        )
        return ep_id

    def test_mark_action_persists_merges_and_respects_account_scope(self) -> None:
        with self.engine.begin() as conn:
            jv_id = self._seed_episode(conn, account="JV", sku="4990000777111")
            xl_id = self._seed_episode(conn, account="XL", sku="4990000777222")

        with self.engine.begin() as conn:
            res1 = mark_candidates_action(
                conn,
                account="JV",
                actor="atambek",
                action="defaults",
                candidate_ids=[jv_id, xl_id],
            )
            self.assertEqual(res1["updatedIds"], [jv_id])
            self.assertEqual(res1["updatedCount"], 1)
            self.assertEqual(res1["action"], "defaults")
            self.assertEqual(res1["by"], "atambek")

            res2 = mark_candidates_action(
                conn,
                account="JV",
                actor="roman",
                action="ai-title",
                candidate_ids=[jv_id],
            )
            self.assertEqual(res2["updatedIds"], [jv_id])

            with self.assertRaises(ProductCatalogError):
                mark_candidates_action(
                    conn,
                    account="JV",
                    actor="roman",
                    action="invalid-action",
                    candidate_ids=[jv_id],
                )

        with self.engine.connect() as conn:
            listed = list_products(conn, account="JV", include_metrics=False)
            row = next(item for item in listed.items if item.id == jv_id)
            self.assertIn("defaults", row.operator_actions)
            self.assertEqual(row.operator_actions["defaults"]["by"], "atambek")
            self.assertIn("ai-title", row.operator_actions)
            self.assertEqual(row.operator_actions["ai-title"]["by"], "roman")

            detail = get_product(conn, account="JV", candidate_episode_id=jv_id)
            self.assertEqual(set(detail.operator_actions.keys()), {"defaults", "ai-title"})

            xl_detail = get_product(conn, account="XL", candidate_episode_id=xl_id)
            self.assertEqual(xl_detail.operator_actions, {})


if __name__ == "__main__":
    unittest.main()

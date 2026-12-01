from __future__ import annotations

import os
import unittest
import uuid

from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from migration_runner import upgrade
from services.product_catalog_service import (
    get_product_catalog_metrics,
    invalidate_product_catalog_metrics_cache,
    list_products,
)


class ProductCatalogMetricsPostgresTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        raw_url = os.environ.get("OTTORESTART_TEST_DATABASE_URL", "").strip()
        if not raw_url:
            raise unittest.SkipTest("Set OTTORESTART_TEST_DATABASE_URL for catalog metrics tests.")
        cls.base_url = make_url(raw_url)
        cls.db_name = f"otto_cat_metrics_{uuid.uuid4().hex[:8]}"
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

    def test_decoupled_metrics_match_list_products_and_invalidate_cleanly(self) -> None:
        run_id = str(uuid.uuid4())
        source_id = str(uuid.uuid4())
        obs_id = str(uuid.uuid4())
        ep_id = str(uuid.uuid4())
        sku = "4990000123456"

        with self.engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO import_runs(id,account,source_filename,total_rows,status,data_scope,run_type,run_mode,run_state,started_at,finished_at) "
                    "VALUES (:id,'JV','direct.json',1,'COMPLETED','PRODUCTION','FILE_IMPORT','BASELINE','SUCCEEDED',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"
                ),
                {"id": run_id},
            )
            conn.execute(
                text(
                    "INSERT INTO source_products(id,account,data_scope,source_type,aftercool_sku,aftercool_ean,original_title,category,attributes_json) "
                    "VALUES (:id,'JV','PRODUCTION','OTTO_DIRECT',:sku,:sku,'Direct Test Sofa','Sofa','{}'::jsonb)"
                ),
                {"id": source_id, "sku": sku},
            )
            conn.execute(
                text(
                    "INSERT INTO otto_status_observations(id,run_id,account,data_scope,sequence_no,requested_sku,response_sku,source_product_id,confirmed_ean,http_status,classification,period,reason,status,market_place_status,active,errors_json,error_codes_json,error_titles_json,unknown_codes_json,response_json,response_hash,reduction_status) "
                    "VALUES (:id,:run,'JV','PRODUCTION',1,:sku,:sku,:sp,:sku,200,'EXACT_CODE','12M','602016 - LOW_PERFORMER','REJECTED','INACTIVE',FALSE,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'{}'::jsonb,'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','OPENED')"
                ),
                {"id": obs_id, "run": run_id, "sku": sku, "sp": source_id},
            )
            conn.execute(
                text(
                    "INSERT INTO candidate_episodes(id,account,data_scope,observed_sku,canonical_identity,source_product_id,confirmed_ean,period,classification,origin,first_observation_id,last_observation_id,last_response_hash) "
                    "VALUES (:id,'JV','PRODUCTION',:sku,:sku,:sp,:sku,'12M','EXACT_CODE','NEW',:obs,:obs,'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')"
                ),
                {"id": ep_id, "sku": sku, "sp": source_id, "obs": obs_id},
            )

        invalidate_product_catalog_metrics_cache("JV")
        with self.engine.connect() as conn:
            fast_list = list_products(
                conn,
                account="JV",
                source="OTTO_DIRECT",
                page=1,
                page_size=100,
                include_metrics=False,
                include_attributes=False,
            )
            self.assertIsNone(fast_list.metrics)
            self.assertEqual(fast_list.page.total, 1)
            self.assertEqual(len(fast_list.items), 1)

            standalone_metrics = get_product_catalog_metrics(conn, account="JV", source="OTTO_DIRECT")
            full_list = list_products(
                conn,
                account="JV",
                source="OTTO_DIRECT",
                page=1,
                page_size=100,
                include_metrics=True,
                include_attributes=False,
            )
            self.assertEqual(standalone_metrics.model_dump(), full_list.metrics.model_dump())
            self.assertEqual(standalone_metrics.total, 1)
            self.assertEqual(standalone_metrics.count_12m, 1)
            self.assertEqual(standalone_metrics.categories, ["Sofa"])

        # Update category and verify cache invalidation reflects the new category
        with self.engine.begin() as conn:
            conn.execute(
                text("UPDATE source_products SET category='Sessel' WHERE id=:id"),
                {"id": source_id},
            )
        invalidate_product_catalog_metrics_cache("JV")
        with self.engine.connect() as conn:
            refreshed = get_product_catalog_metrics(conn, account="JV", source="OTTO_DIRECT")
            self.assertEqual(refreshed.categories, ["Sessel"])


if __name__ == "__main__":
    unittest.main()

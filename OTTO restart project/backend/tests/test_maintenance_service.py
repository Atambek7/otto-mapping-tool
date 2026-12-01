from __future__ import annotations

import os
import tempfile
import time
import unittest
import uuid
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from migration_runner import upgrade
from services.maintenance_service import (
    prune_expired_idempotency_keys,
    prune_orphaned_media_files,
)


class MaintenanceServicePostgresTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        raw_url = os.environ.get("OTTORESTART_TEST_DATABASE_URL", "").strip()
        if not raw_url:
            raise unittest.SkipTest("Set OTTORESTART_TEST_DATABASE_URL for maintenance tests.")
        cls.base_url = make_url(raw_url)
        cls.db_name = f"otto_maint_test_{uuid.uuid4().hex[:8]}"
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

    def test_prune_expired_idempotency_keys_respects_dry_run_and_retention(self) -> None:
        old_key = f"old-key-{uuid.uuid4().hex}"
        fresh_key = f"fresh-key-{uuid.uuid4().hex}"
        with self.engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO restart_idempotency_keys (key, request_hash, response_body, created_at, data_scope) "
                    "VALUES (:old_key, 'h1', '{}', CURRENT_TIMESTAMP - INTERVAL '45 days', 'PRODUCTION'), "
                    "       (:fresh_key, 'h2', '{}', CURRENT_TIMESTAMP - INTERVAL '2 days', 'PRODUCTION')"
                ),
                {"old_key": old_key, "fresh_key": fresh_key},
            )
            dry = prune_expired_idempotency_keys(conn, retention_days=30, dry_run=True)
            self.assertTrue(dry["dryRun"])
            self.assertGreaterEqual(dry["eligibleCount"], 1)
            self.assertEqual(dry["deletedCount"], 0)

            applied = prune_expired_idempotency_keys(conn, retention_days=30, dry_run=False)
            self.assertFalse(applied["dryRun"])
            self.assertGreaterEqual(applied["deletedCount"], 1)

            remaining = {
                row[0]
                for row in conn.execute(
                    text("SELECT key FROM restart_idempotency_keys WHERE key IN (:a, :b)"),
                    {"a": old_key, "b": fresh_key},
                )
            }
        self.assertEqual(remaining, {fresh_key})

    def test_prune_orphaned_media_files_preserves_referenced_and_recent_files(self) -> None:
        ref_hero = "upscaled_JV_refhero001.jpg"
        ref_attr = "upscaled_XL_refattr002.jpg"
        orphan_old = "upscaled_JV_orphanold003.jpg"
        orphan_recent = "upscaled_JV_orphannew004.jpg"
        unrelated = "notes.txt"

        with self.engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO source_products (id, account, data_scope, source_type, aftercool_sku, aftercool_ean, "
                    "original_title, image_url, attributes_json) VALUES "
                    "(:id1, 'JV', 'PRODUCTION', 'OTTO_DIRECT', 'SKU-M1', '4990000009001', 'Hero', :hero, '{}'::jsonb), "
                    "(:id2, 'XL', 'PRODUCTION', 'OTTO_DIRECT', 'SKU-M2', '4990000009002', 'Attr', NULL, CAST(:attrs AS jsonb))"
                ),
                {
                    "id1": str(uuid.uuid4()),
                    "id2": str(uuid.uuid4()),
                    "hero": f"https://omt.automatonsoft.de/restart/media/{ref_hero}",
                    "attrs": f'{{"portalMediaGallery":[{{"url":"https://omt.automatonsoft.de/restart/media/{ref_attr}"}}]}}',
                },
            )

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            now = time.time()
            old_ts = now - (72 * 3600)
            recent_ts = now - (2 * 3600)

            for name, mtime in (
                (ref_hero, old_ts),
                (ref_attr, old_ts),
                (orphan_old, old_ts),
                (orphan_recent, recent_ts),
                (unrelated, old_ts),
            ):
                p = root / name
                p.write_bytes(b"fixture-bytes")
                os.utime(p, (mtime, mtime))

            with self.engine.begin() as conn:
                dry = prune_orphaned_media_files(conn, media_dir=root, min_age_hours=48, dry_run=True, now_epoch=now)
                self.assertEqual(dry["orphanCount"], 1)
                self.assertEqual(dry["deletedCount"], 0)
                self.assertTrue((root / orphan_old).exists())

                applied = prune_orphaned_media_files(conn, media_dir=root, min_age_hours=48, dry_run=False, now_epoch=now)
                self.assertEqual(applied["orphanCount"], 1)
                self.assertEqual(applied["deletedCount"], 1)

            self.assertFalse((root / orphan_old).exists())
            self.assertTrue((root / ref_hero).exists())
            self.assertTrue((root / ref_attr).exists())
            self.assertTrue((root / orphan_recent).exists())
            self.assertTrue((root / unrelated).exists())

    def test_prune_media_deletes_old_published_but_preserves_active_and_recent_published(self) -> None:
        active_file = "upscaled_JV_active00001.jpg"
        recent_pub_file = "upscaled_JV_recpub00002.jpg"
        old_pub_file = "upscaled_JV_oldpub00003.jpg"

        with self.engine.begin() as conn:
            run_id = str(uuid.uuid4())
            conn.execute(
                text(
                    "INSERT INTO import_runs(id,account,source_filename,total_rows,status,data_scope,run_type,run_mode,run_state,started_at,finished_at) "
                    "VALUES (:id,'JV','maint.json',3,'COMPLETED','PRODUCTION','FILE_IMPORT','BASELINE','SUCCEEDED',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"
                ),
                {"id": run_id},
            )
            for idx, (fname, op_status, days_ago) in enumerate(
                [
                    (active_file, "READY", 20),
                    (recent_pub_file, "PUBLISHED", 2),
                    (old_pub_file, "PUBLISHED", 14),
                ],
                start=1,
            ):
                sp_id = str(uuid.uuid4())
                obs_id = str(uuid.uuid4())
                ep_id = str(uuid.uuid4())
                op_id = str(uuid.uuid4())
                rev_id = str(uuid.uuid4())
                sku = f"49900000091{idx:02d}"
                conn.execute(
                    text(
                        "INSERT INTO source_products (id, account, data_scope, source_type, aftercool_sku, aftercool_ean, original_title, image_url) "
                        "VALUES (:id, 'JV', 'PRODUCTION', 'OTTO_DIRECT', :sku, :sku, 'Title', :url)"
                    ),
                    {"id": sp_id, "sku": sku, "url": f"https://omt.automatonsoft.de/restart/media/{fname}"},
                )
                conn.execute(
                    text(
                        "INSERT INTO otto_status_observations(id,run_id,account,data_scope,sequence_no,requested_sku,response_sku,source_product_id,confirmed_ean,http_status,classification,period,reason,status,market_place_status,active,errors_json,error_codes_json,error_titles_json,unknown_codes_json,response_json,response_hash,reduction_status) "
                        "VALUES (:id,:run,'JV','PRODUCTION',:seq,:sku,:sku,:sp,:sku,200,'EXACT_CODE','3M','602016 - LOW_PERFORMER','REJECTED','INACTIVE',FALSE,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'{}'::jsonb,:rhash,'OPENED')"
                    ),
                    {"id": obs_id, "run": run_id, "seq": idx, "sku": sku, "sp": sp_id, "rhash": f"{idx:064x}"},
                )
                conn.execute(
                    text(
                        "INSERT INTO candidate_episodes(id,account,data_scope,observed_sku,canonical_identity,source_product_id,confirmed_ean,period,classification,origin,first_observation_id,last_observation_id,last_response_hash) "
                        "VALUES (:id,'JV','PRODUCTION',:sku,:sku,:sp,:sku,'3M','EXACT_CODE','NEW',:obs,:obs,:rhash)"
                    ),
                    {"id": ep_id, "sp": sp_id, "sku": sku, "obs": obs_id, "rhash": f"{idx:064x}"},
                )
                ev_id = str(uuid.uuid4()) if op_status == "PUBLISHED" else None
                if ev_id is not None:
                    conn.execute(
                        text(
                            "INSERT INTO restart_events (id, account, data_scope, event_type, entity_type, entity_id, summary, metadata_json) "
                            "VALUES (:id, 'JV', 'PRODUCTION', 'OTTO_CONFIRMED', 'OPERATION', :op_id, 'confirmed', '{}'::jsonb)"
                        ),
                        {"id": ev_id, "op_id": op_id},
                    )
                conn.execute(
                    text(
                        "INSERT INTO restart_operations "
                        "(id, account, data_scope, source_product_id, candidate_episode_id, period, status, attempt_number, created_by, "
                        "target_sku, submission_state, processing_evidence_event_id, online_observation_id, current_revision_number, updated_at) "
                        "VALUES (:id, 'JV', 'PRODUCTION', :sp_id, :ep_id, '3M', :status, 1, 'test', "
                        ":target_sku, :sub_state, :ev_id, :online_obs_id, 1, CURRENT_TIMESTAMP - make_interval(days => :days))"
                    ),
                    {
                        "id": op_id,
                        "sp_id": sp_id,
                        "ep_id": ep_id,
                        "status": op_status,
                        "target_sku": sku if op_status == "PUBLISHED" else None,
                        "sub_state": "CONFIRMED" if op_status == "PUBLISHED" else "NEVER_SUBMITTED",
                        "ev_id": ev_id,
                        "online_obs_id": obs_id if op_status == "PUBLISHED" else None,
                        "days": days_ago,
                    },
                )
                conn.execute(
                    text(
                        "INSERT INTO operation_revisions "
                        "(id, account, data_scope, operation_id, revision_number, payload_hash, source_snapshot_json, content_json, price_snapshot_json, fulfillment_snapshot_json, payload_json, created_by) "
                        "VALUES (:id, 'JV', 'PRODUCTION', :op_id, 1, :hash, '{}'::jsonb, CAST(:content AS jsonb), '{}'::jsonb, '{}'::jsonb, CAST(:payload AS jsonb), 'test')"
                    ),
                    {
                        "id": rev_id,
                        "op_id": op_id,
                        "hash": f"{idx:064x}",
                        "content": f'{{"images":[{{"url":"https://omt.automatonsoft.de/restart/media/{fname}"}}]}}',
                        "payload": f'{{"ottoProductPayload":{{"mediaAssets":[{{"type":"IMAGE","location":"https://omt.automatonsoft.de/restart/media/{fname}"}}]}}}}',
                    },
                )

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            now = time.time()
            old_ts = now - (10 * 24 * 3600)
            for fname in (active_file, recent_pub_file, old_pub_file):
                p = root / fname
                p.write_bytes(b"fixture-img")
                os.utime(p, (old_ts, old_ts))

            with self.engine.begin() as conn:
                res = prune_orphaned_media_files(
                    conn,
                    media_dir=root,
                    min_age_hours=48,
                    published_retention_days=7,
                    dry_run=False,
                    now_epoch=now,
                )
                self.assertEqual(res["deletedCount"], 1)

            self.assertTrue((root / active_file).exists())
            self.assertTrue((root / recent_pub_file).exists())
            self.assertFalse((root / old_pub_file).exists())


if __name__ == "__main__":
    unittest.main()

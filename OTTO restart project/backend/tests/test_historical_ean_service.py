from __future__ import annotations

import os
import tempfile
import unittest
import uuid
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from migration_runner import upgrade
from services.discovery_service import create_import_run
from services.historical_ean_service import (
    TIMUR_NOV_2025_SOURCE_LABEL,
    backfill_historical_ean_links,
    import_historical_ean_xlsx,
    materialize_historical_ean_link_for_product,
)
from services.import_pipeline import _persist_source_product
from services.library_service import list_links, lookup_aftercool


class HistoricalEanServicePostgresTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        raw_url = os.environ.get("OTTORESTART_TEST_DATABASE_URL", "").strip()
        if not raw_url:
            raise unittest.SkipTest("Set OTTORESTART_TEST_DATABASE_URL for historical EAN PostgreSQL tests.")
        cls.base_url = make_url(raw_url)
        if cls.base_url.get_backend_name() != "postgresql":
            raise RuntimeError("OTTORESTART_TEST_DATABASE_URL must use PostgreSQL.")
        if cls.base_url.host not in {"localhost", "127.0.0.1", "::1"}:
            raise RuntimeError("Tests accept loopback PostgreSQL only.")
        if "test" not in (cls.base_url.database or "").lower():
            raise RuntimeError("The explicit test database name must contain 'test'.")
        cls.admin_engine = create_engine(cls.base_url.set(database="postgres"), pool_pre_ping=True)

    @classmethod
    def tearDownClass(cls) -> None:
        engine = getattr(cls, "admin_engine", None)
        if engine is not None:
            engine.dispose()

    def setUp(self) -> None:
        self.database_name = f"ottorestart_hist_ean_test_{uuid.uuid4().hex}"
        quote = self.admin_engine.dialect.identifier_preparer.quote_identifier
        with self.admin_engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
            connection.exec_driver_sql(f"CREATE DATABASE {quote(self.database_name)} TEMPLATE template0")
        self.engine = create_engine(self.base_url.set(database=self.database_name), pool_pre_ping=True)
        upgrade(self.engine)

    def tearDown(self) -> None:
        self.engine.dispose()
        quote = self.admin_engine.dialect.identifier_preparer.quote_identifier
        with self.admin_engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
            connection.exec_driver_sql(f"DROP DATABASE IF EXISTS {quote(self.database_name)}")

    def _build_xlsx(self, path: Path, main_rows: list[tuple[str, str]], amb_rows: list[tuple[str, str]] | None = None) -> None:
        import openpyxl

        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "OLD_NEW_10195"
        ws.append(["OLD_EAN", "NEW_EAN"])
        for row in main_rows:
            ws.append(list(row))
        if amb_rows is not None:
            ws_amb = wb.create_sheet("OLD_неоднозначные")
            ws_amb.append(["OLD_EAN", "NEW_EAN"])
            for row in amb_rows:
                ws_amb.append(list(row))
        wb.save(path)
        wb.close()

    def test_import_xlsx_preserves_ambiguous_sheet_and_auto_links_on_persist(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            xlsx_path = Path(tmpdir) / "xl_timur.xlsx"
            self._build_xlsx(
                xlsx_path,
                main_rows=[
                    ("4067282188709", "4070863392778"),
                    ("4067282115422", "4070863400091"),
                ],
                amb_rows=[
                    ("4067282115422", "4070863400091"),
                    ("4067282115422", "4070863400305"),
                ],
            )
            with self.engine.begin() as conn:
                res1 = import_historical_ean_xlsx(conn, account="XL", file_path=xlsx_path)
                # Idempotent repeat
                res2 = import_historical_ean_xlsx(conn, account="XL", file_path=xlsx_path)

            self.assertEqual(res1["totalPairs"], 3)
            self.assertEqual(res1["ambiguousOldEanCount"], 2)
            self.assertEqual(res2["totalPairs"], 3)

        # Simulate a new 3M/12M product arriving in XL with Timur's new_ean
        with self.engine.begin() as conn:
            run_id = create_import_run(conn, "XL", "INCREMENTAL_SCAN", "INCREMENTAL")
            sp_id = _persist_source_product(
                conn,
                account="XL",
                run_id=run_id,
                run_mode="INCREMENTAL",
                period="12M",
                sku="4070863392778",
                ean="4070863392778",
                source={
                    "title": "Timur Historical Sofa",
                    "sku": "4070863392778",
                    "ean": "4070863392778",
                    "factory_id": "fac-timur",
                    "factory_name": "Timur Factory",
                },
                source_type="AFTERCOOL",
            )
            self.assertIsNotNone(sp_id)

            # Account isolation: same new_ean in JV must NOT match XL registry
            jv_run = create_import_run(conn, "JV", "INCREMENTAL_SCAN", "INCREMENTAL")
            jv_sp = _persist_source_product(
                conn,
                account="JV",
                run_id=jv_run,
                run_mode="INCREMENTAL",
                period="12M",
                sku="4070863392778",
                ean="4070863392778",
                source={"title": "JV Same EAN", "sku": "4070863392778", "ean": "4070863392778"},
                source_type="OTTO_DIRECT",
            )
            self.assertIsNotNone(jv_sp)

        with self.engine.connect() as conn:
            xl_links = list_links(conn, account="XL")
            jv_links = list_links(conn, account="JV")
            pool = conn.execute(
                text("SELECT account, status, eligibility_status, quarantine_reason FROM ean_pool WHERE ean='4070863392778'")
            ).mappings().one()
            aftercool_lookup = lookup_aftercool(conn, account="XL", source_ean="4067282188709")

        self.assertEqual(len(xl_links["items"]), 1)
        self.assertEqual(len(jv_links["items"]), 0)
        item = xl_links["items"][0]
        self.assertEqual(item["sourceEan"], "4067282188709")
        self.assertEqual(item["newEan"], "4070863392778")
        self.assertEqual(item["linkStatus"], "ACTIVE")
        self.assertIsNone(item["operationId"])
        self.assertEqual(item["historicalSource"], TIMUR_NOV_2025_SOURCE_LABEL)

        self.assertEqual(pool["account"], "XL")
        self.assertEqual(pool["status"], "QUARANTINED")
        self.assertEqual(pool["eligibility_status"], "INELIGIBLE")
        self.assertEqual(pool["quarantine_reason"], TIMUR_NOV_2025_SOURCE_LABEL)

        self.assertEqual(len(aftercool_lookup["items"]), 1)
        self.assertEqual(aftercool_lookup["items"][0]["linkedIdentifiers"][0]["ean"], "4070863392778")

    def test_backfill_links_existing_source_products_idempotently(self) -> None:
        with self.engine.begin() as conn:
            run_id = create_import_run(conn, "JV", "FILE_IMPORT", "BASELINE")
            sp_id = _persist_source_product(
                conn,
                account="JV",
                run_id=run_id,
                run_mode="BASELINE",
                period="3M",
                sku="4069943588545",
                ean="4069943588545",
                source={"title": "Existing JV Product", "sku": "4069943588545", "ean": "4069943588545"},
                source_type="OTTO_DIRECT",
            )
            self.assertIsNotNone(sp_id)

        with tempfile.TemporaryDirectory() as tmpdir:
            xlsx_path = Path(tmpdir) / "jv_timur.xlsx"
            self._build_xlsx(xlsx_path, main_rows=[("4062292358708", "4069943588545")])
            with self.engine.begin() as conn:
                import_historical_ean_xlsx(conn, account="JV", file_path=xlsx_path)
                bf1 = backfill_historical_ean_links(conn, account="JV")
                bf2 = backfill_historical_ean_links(conn, account="JV")
                # Also verify direct repeat call is idempotent
                rep = materialize_historical_ean_link_for_product(
                    conn, account="JV", source_product_id=str(sp_id), candidate_ean="4069943588545",
                )

        self.assertEqual(bf1["createdLinks"], 1)
        self.assertEqual(bf2["matchedProducts"], 0)
        self.assertIsNotNone(rep)
        self.assertFalse(rep["created"])


if __name__ == "__main__":
    unittest.main()

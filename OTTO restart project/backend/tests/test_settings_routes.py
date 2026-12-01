from __future__ import annotations

import json
import os
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import uuid

from fastapi import HTTPException
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from migration_runner import upgrade
from routers.settings import AiModelUpdateRequest, content_defaults, runtime_settings, update_ai_model
from runtime_mode import RuntimeConfig, RuntimeMode
from services.ai_model_settings import resolve_openai_settings
from services.categories_repo import CATEGORIES


class RuntimeSettingsUnitTests(unittest.TestCase):
    def request(self, accounts=("JV", "XL")):
        return SimpleNamespace(
            state=SimpleNamespace(principal=SimpleNamespace(subject="offline-operator", accounts=frozenset(accounts))),
            app=SimpleNamespace(state=SimpleNamespace(runtime_config=RuntimeConfig(
                mode=RuntimeMode.PRODUCTION, otto_read_enabled=True, openai_enabled=True,
                product_write_enabled=True,
            ))),
        )

    def test_settings_expose_flags_and_account_price_rules_without_credentials(self):
        env = {
            "OTTORESTART_OTTO_XL_CLIENT_ID": "offline-id",
            "OTTORESTART_OTTO_XL_CLIENT_SECRET": "never-return-this-secret",
            "OTTORESTART_OPENAI_API_KEY": "never-return-this-key",
            "OTTORESTART_OPENAI_MODEL": "offline-model",
        }
        with patch.dict("os.environ", env, clear=True):
            result = runtime_settings(self.request(), "XL")
            jv = runtime_settings(self.request(), "JV")
        self.assertTrue(result["otto"]["configured"])
        self.assertFalse(jv["otto"]["configured"])
        self.assertEqual(result["price"]["discountCents"], 2000)
        self.assertEqual(jv["price"]["discountCents"], 1000)
        self.assertTrue(result["ai"]["available"])
        self.assertNotIn("never-return", json.dumps(result))
        self.assertFalse(result["publication"]["availabilityWriteEnabled"])

    def test_settings_and_defaults_reject_inaccessible_account(self):
        with self.assertRaises(HTTPException) as error:
            runtime_settings(self.request(("JV",)), "XL")
        self.assertEqual(error.exception.status_code, 403)
        with self.assertRaises(HTTPException):
            content_defaults(self.request(("JV",)), "XL", "Sofa")

    def test_default_suggestions_require_real_category_and_match_selected_account(self):
        with self.assertRaises(HTTPException) as error:
            content_defaults(self.request(), "XL", "NOT_A_REAL_CATEGORY_987")
        self.assertEqual(error.exception.status_code, 422)
        category = next(item for item in CATEGORIES if item.get("name") == "Skulptur")
        result = content_defaults(self.request(), "XL", category["name"])
        self.assertEqual(result["account"], "XL")
        self.assertTrue(result["attributes"])
        self.assertNotIn("JVMOEBEL", json.dumps(result["attributes"]).upper())


class AccountAiSettingsPostgresTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        raw_url = os.environ.get("OTTORESTART_TEST_DATABASE_URL", "").strip()
        if not raw_url:
            raise unittest.SkipTest("Set OTTORESTART_TEST_DATABASE_URL for PostgreSQL settings tests.")
        cls.base_url = make_url(raw_url)
        if not cls.base_url.drivername.startswith("postgresql"):
            raise RuntimeError("OTTORESTART_TEST_DATABASE_URL must use PostgreSQL.")
        app_url = os.environ.get("OTTORESTART_DATABASE_URL", "").strip()
        if app_url and make_url(app_url) == cls.base_url:
            raise RuntimeError("Application and settings test database URLs must be different.")
        cls.admin_engine = create_engine(cls.base_url.set(database="postgres"), pool_pre_ping=True)
        with cls.admin_engine.connect() as connection:
            version = int(connection.execute(text("SELECT current_setting('server_version_num')")).scalar_one())
        if not 150000 <= version < 160000:
            raise RuntimeError("PostgreSQL 15 is required for settings tests.")

    @classmethod
    def tearDownClass(cls) -> None:
        engine = getattr(cls, "admin_engine", None)
        if engine is not None:
            engine.dispose()

    def setUp(self) -> None:
        self.database_name = f"ottorestart_settings_test_{uuid.uuid4().hex}"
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

    def _request(self, accounts=("JV", "XL"), *, origin="http://testserver", csrf_verified=True):
        return SimpleNamespace(
            headers={"origin": origin},
            state=SimpleNamespace(
                principal=SimpleNamespace(
                    kind="operator",
                    subject="operator-1",
                    accounts=frozenset(accounts),
                    permissions=frozenset({"restart:read", "restart:write"}),
                    csrf_verified=csrf_verified,
                )
            ),
            app=SimpleNamespace(
                state=SimpleNamespace(
                    database_engine=self.engine,
                    allowed_origins=frozenset({"http://testserver"}),
                    runtime_config=RuntimeConfig(
                        mode=RuntimeMode.PRODUCTION,
                        otto_read_enabled=True,
                        openai_enabled=True,
                        product_write_enabled=True,
                    ),
                )
            ),
        )

    def test_account_scoped_gpt6_luna_selection_persists_and_resolves(self) -> None:
        env = {
            "OTTORESTART_OPENAI_API_KEY": "secret-key",
            "OTTORESTART_OPENAI_MODEL": "gpt-4o-mini",
        }
        with patch.dict("os.environ", env, clear=True):
            initial_xl = runtime_settings(self._request(), "XL")
            self.assertEqual(initial_xl["ai"]["model"], "gpt-4o-mini")
            self.assertEqual(initial_xl["ai"]["presetId"], "gpt-4o-mini")
            self.assertEqual(
                [item["id"] for item in initial_xl["ai"]["availableModels"]],
                ["gpt-4o-mini", "gpt-6-luna:medium"],
            )

            updated = update_ai_model(
                AiModelUpdateRequest(account="XL", presetId="gpt-6-luna:medium"),
                self._request(),
                x_csrf_token="csrf-ok",
            )
            self.assertEqual(updated["model"], "gpt-6-luna")
            self.assertEqual(updated["reasoningEffort"], "medium")
            self.assertEqual(updated["presetId"], "gpt-6-luna:medium")

            reloaded_xl = runtime_settings(self._request(), "XL")
            reloaded_jv = runtime_settings(self._request(), "JV")
            self.assertEqual(reloaded_xl["ai"]["model"], "gpt-6-luna")
            self.assertEqual(reloaded_xl["ai"]["reasoningEffort"], "medium")
            self.assertEqual(reloaded_xl["ai"]["presetId"], "gpt-6-luna:medium")
            self.assertEqual(reloaded_jv["ai"]["model"], "gpt-4o-mini")
            self.assertIsNone(reloaded_jv["ai"]["reasoningEffort"])

            with self.engine.connect() as conn:
                xl_settings = resolve_openai_settings(conn, account="XL", environment=env)
                jv_settings = resolve_openai_settings(conn, account="JV", environment=env)
                event_count = conn.execute(
                    text("SELECT COUNT(*) FROM restart_events WHERE account='XL' AND event_type='AI_MODEL_UPDATED'")
                ).scalar_one()
            self.assertEqual((xl_settings.model, xl_settings.reasoning_effort), ("gpt-6-luna", "medium"))
            self.assertEqual((jv_settings.model, jv_settings.reasoning_effort), ("gpt-4o-mini", None))
            self.assertEqual(event_count, 1)

            with self.assertRaises(HTTPException) as bad_preset:
                update_ai_model(
                    AiModelUpdateRequest(account="XL", presetId="unknown-model"),
                    self._request(),
                    x_csrf_token="csrf-ok",
                )
            self.assertEqual(bad_preset.exception.status_code, 422)

            with self.assertRaises(HTTPException) as missing_csrf:
                update_ai_model(
                    AiModelUpdateRequest(account="XL", presetId="gpt-4o-mini"),
                    self._request(),
                    x_csrf_token=None,
                )
            self.assertEqual(missing_csrf.exception.status_code, 403)

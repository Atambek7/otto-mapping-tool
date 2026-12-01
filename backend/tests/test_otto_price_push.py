from __future__ import annotations

import unittest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import models
from services.otto_price_push_service import (
    is_price_pending_otto_push,
    preview_factory_price_updates,
    push_factory_price_updates,
)


class _FakeOttoClient:
    def __init__(self, *, fail_skus: dict[str, str] | None = None):
        self.fail_skus = fail_skus or {}
        self.payloads: list[list[dict]] = []

    def update_prices(self, payload: list[dict]) -> dict:
        self.payloads.append(payload)
        return {
            "status_code": 202,
            "request_attempted": True,
            "response": {"links": [{"rel": "self", "href": "/v5/products/update-tasks/task-1"}]},
        }

    def get_update_task(self, task_href_or_id: str) -> dict:
        return {"state": "done"}

    def get_task_failed_details(self, task_href_or_id: str) -> list[dict]:
        return [
            {"sku": sku, "errors": [{"code": "PRICE_ERR", "title": msg}]}
            for sku, msg in self.fail_skus.items()
        ]


class OttoPricePushServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite:///:memory:")
        models.Base.metadata.create_all(
            bind=self.engine,
            tables=[
                models.ProductMapping.__table__,
                models.AccountSettings.__table__,
                models.FactoryProductExclusion.__table__,
            ],
        )
        self.Session = sessionmaker(bind=self.engine)
        self.db = self.Session()
        self.db.add(
            models.AccountSettings(
                account_name=models.AccountType.JV,
                otto_client_id="cid-jv",
                otto_client_secret="sec-jv",
            )
        )
        self.db.commit()

    def tearDown(self) -> None:
        self.db.close()
        self.engine.dispose()

    def test_is_price_pending_helper(self) -> None:
        self.assertTrue(is_price_pending_otto_push(True, "499.99", None))
        self.assertFalse(is_price_pending_otto_push(True, "499.99", "499.99"))
        self.assertTrue(is_price_pending_otto_push(True, "599", "499.99"))
        self.assertFalse(is_price_pending_otto_push(False, "499.99", None))
        self.assertFalse(is_price_pending_otto_push(True, "0", None))

    def test_preview_and_push_all_statuses_without_msrp_and_partial_failure(self) -> None:
        self.db.add_all([
            models.ProductMapping(
                product_ean="4071000000001",
                factory_id="504180",
                account_name=models.AccountType.JV,
                status="Published",
                product_name="Published Sofa",
                price="1949.99",
                has_manual_price=True,
            ),
            models.ProductMapping(
                product_ean="4071000000002",
                factory_id="504180",
                account_name=models.AccountType.JV,
                status="Ready",
                product_name="Ready Table",
                price="799",
                has_manual_price=True,
            ),
            models.ProductMapping(
                product_ean="4071000000003",
                factory_id="504180",
                account_name=models.AccountType.JV,
                status="Published",
                product_name="Already Synced",
                price="499.99",
                has_manual_price=True,
                otto_price_synced_value="499.99",
            ),
            models.ProductMapping(
                product_ean="4071000000004",
                factory_id="504180",
                account_name=models.AccountType.JV,
                status="Published",
                product_name="Auto Price Only",
                price="299.99",
                has_manual_price=False,
            ),
            models.ProductMapping(
                product_ean="4071000000005",
                factory_id="504180",
                account_name=models.AccountType.XL,
                status="Published",
                product_name="XL Product",
                price="999",
                has_manual_price=True,
            ),
        ])
        self.db.commit()

        preview = preview_factory_price_updates(self.db, account="JV", factory_id="504180")
        self.assertEqual(preview["count"], 2)
        self.assertEqual([i["ean"] for i in preview["items"]], ["4071000000001", "4071000000002"])

        fake = _FakeOttoClient(fail_skus={"4071000000002": "SKU not found"})
        res = push_factory_price_updates(
            self.db,
            account="JV",
            factory_id="504180",
            client_factory=lambda _cid, _sec: fake,
            poll_interval_seconds=0.01,
            max_poll_seconds=1.0,
        )
        self.assertEqual(res["status"], "partial")
        self.assertEqual(res["succeeded_count"], 1)
        self.assertEqual(res["failed_count"], 1)

        # Verify payload sends ONLY standardPrice (no msrp)
        self.assertEqual(len(fake.payloads), 1)
        for entry in fake.payloads[0]:
            self.assertIn("standardPrice", entry)
            self.assertNotIn("msrp", entry)

        # Verify DB updated ONLY succeeded EAN
        m1 = self.db.query(models.ProductMapping).filter_by(product_ean="4071000000001").one()
        m2 = self.db.query(models.ProductMapping).filter_by(product_ean="4071000000002").one()
        self.assertEqual(m1.otto_price_synced_value, "1949.99")
        self.assertIsNotNone(m1.otto_price_synced_at)
        self.assertIsNone(m2.otto_price_synced_value)

        # Subsequent preview returns only the failed EAN
        preview_after = preview_factory_price_updates(self.db, account="JV", factory_id="504180")
        self.assertEqual([i["ean"] for i in preview_after["items"]], ["4071000000002"])


if __name__ == "__main__":
    unittest.main()

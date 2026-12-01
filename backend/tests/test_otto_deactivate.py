import datetime
import unittest
from unittest.mock import MagicMock

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import models
from services.otto_deactivate_service import (
    execute_deactivation,
    parse_eans,
    preview_deactivation,
)


class OttoDeactivateServiceTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
        models.Base.metadata.create_all(bind=self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.db = self.Session()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_parse_eans_deduplicates_and_filters_invalid(self):
        valid, invalid = parse_eans([
            "EAN",
            "4070863568456, 4070863568463\n4070863568456",
            "bad-token; 12345; 4070863568470",
        ])
        self.assertEqual(valid, ["4070863568456", "4070863568463", "4070863568470"])
        self.assertEqual(invalid, ["bad-token", "12345"])

    def test_preview_and_execute_deactivation_account_scoped_and_preserves_drip_schedule(self):
        # Seed XL mappings (2 target + 1 untouched sibling in same active plan)
        self.db.add_all([
            models.ProductMapping(
                product_ean="4070863568456",
                factory_id="483490",
                account_name=models.AccountType.XL,
                category_id="25785",
                status="Published",
                needs_republish=True,
                ai_attributes=["Farbe"],
                published_at=datetime.datetime.utcnow(),
            ),
            models.ProductMapping(
                product_ean="4070863568463",
                factory_id="483490",
                account_name=models.AccountType.XL,
                category_id="25785",
                status="Ready",
            ),
            models.ProductMapping(
                product_ean="4070863568999",
                factory_id="483490",
                account_name=models.AccountType.XL,
                category_id="25785",
                status="Ready",
            ),
            # JV mapping with same EAN must NOT be touched when deactivating XL
            models.ProductMapping(
                product_ean="4070863568456",
                factory_id="504521",
                account_name=models.AccountType.JV,
                category_id="25785",
                status="Published",
            ),
        ])
        self.db.add_all([
            models.ProductAttribute(
                product_ean="4070863568456",
                account_name=models.AccountType.XL,
                attribute_name="Farbe",
                attribute_value="Blau",
            ),
            models.ProductAttribute(
                product_ean="4070863568456",
                account_name=models.AccountType.JV,
                attribute_name="Farbe",
                attribute_value="Blau",
            ),
        ])

        plan = models.PublishPlan(
            factory_id="483490",
            account_name=models.AccountType.XL,
            total_products=2,
            total_days=5,
            status=models.PlanStatus.ACTIVE,
        )
        self.db.add(plan)
        self.db.flush()

        self.db.add_all([
            models.PublishQueueItem(
                plan_id=plan.id,
                product_ean="4070863568463",
                account_name=models.AccountType.XL,
                category_id="25785",
                scheduled_day=2,
                scheduled_date=datetime.datetime.utcnow(),
                status=models.QueueItemStatus.PENDING,
            ),
            models.PublishQueueItem(
                plan_id=plan.id,
                product_ean="4070863568999",
                account_name=models.AccountType.XL,
                category_id="25785",
                scheduled_day=3,
                scheduled_date=datetime.datetime.utcnow(),
                status=models.QueueItemStatus.PENDING,
            ),
        ])
        self.db.commit()

        # 1. Preview
        prev = preview_deactivation(
            self.db,
            account="XL",
            raw_eans=["4070863568456", "4070863568463", "4070863568777"],
        )
        self.assertEqual(prev["total_valid_eans"], 3)
        self.assertEqual(prev["found_in_db"], 2)
        self.assertEqual(prev["not_in_db"], 1)
        self.assertEqual(prev["drip_pending_count"], 1)
        self.assertEqual(prev["affected_plan_ids"], [plan.id])

        # 2. Execute (mock OTTO API 202 Accepted)
        mock_client = MagicMock()
        mock_client.update_active_status.return_value = {
            "status_code": 202,
            "request_attempted": True,
            "response": {"state": "pending", "links": [{"rel": "self", "href": "/v5/products/update-tasks/abc"}]},
        }

        res = execute_deactivation(
            self.db,
            account="XL",
            raw_eans=["4070863568456", "4070863568463", "4070863568777"],
            client_factory=lambda acc: mock_client,
        )

        mock_client.update_active_status.assert_called_once_with(
            ["4070863568456", "4070863568463", "4070863568777"], active=False
        )
        self.assertEqual(res["otto_accepted_count"], 3)
        self.assertEqual(res["otto_failed_count"], 0)
        self.assertEqual(res["mappings_reset_count"], 2)
        self.assertEqual(res["attributes_deleted_count"], 1)
        self.assertEqual(res["drip_removed_count"], 1)

        # XL target mappings are reset to Not Mapped
        m1 = self.db.query(models.ProductMapping).filter_by(account_name=models.AccountType.XL, product_ean="4070863568456").one()
        self.assertIsNone(m1.category_id)
        self.assertEqual(m1.status, "Not Mapped")
        self.assertFalse(m1.needs_republish)
        self.assertIsNone(m1.published_at)
        self.assertEqual(m1.ai_attributes, [])

        # JV mapping and JV attribute are completely untouched
        m_jv = self.db.query(models.ProductMapping).filter_by(account_name=models.AccountType.JV, product_ean="4070863568456").one()
        self.assertEqual(m_jv.category_id, "25785")
        self.assertEqual(m_jv.status, "Published")
        self.assertEqual(
            self.db.query(models.ProductAttribute).filter_by(account_name=models.AccountType.JV, product_ean="4070863568456").count(),
            1,
        )

        # Drip Feed plan remains ACTIVE with 1 remaining untouched sibling on day 3
        self.db.refresh(plan)
        self.assertEqual(plan.status, models.PlanStatus.ACTIVE)
        self.assertEqual(plan.total_products, 1)
        rem_items = self.db.query(models.PublishQueueItem).filter_by(plan_id=plan.id).all()
        self.assertEqual(len(rem_items), 1)
        self.assertEqual(rem_items[0].product_ean, "4070863568999")
        self.assertEqual(rem_items[0].scheduled_day, 3)

    def test_deactivation_still_resets_and_removes_from_drip_when_otto_returns_error(self):
        self.db.add(
            models.ProductMapping(
                product_ean="4070863568500",
                factory_id="483490",
                account_name=models.AccountType.XL,
                category_id="25785",
                status="Ready",
            )
        )
        plan = models.PublishPlan(
            factory_id="483490",
            account_name=models.AccountType.XL,
            total_products=1,
            total_days=3,
            status=models.PlanStatus.ACTIVE,
        )
        self.db.add(plan)
        self.db.flush()
        self.db.add(
            models.PublishQueueItem(
                plan_id=plan.id,
                product_ean="4070863568500",
                account_name=models.AccountType.XL,
                category_id="25785",
                scheduled_day=1,
                scheduled_date=datetime.datetime.utcnow(),
                status=models.QueueItemStatus.PENDING,
            )
        )
        self.db.commit()

        mock_client = MagicMock()
        mock_client.update_active_status.return_value = {
            "status_code": 404,
            "request_attempted": True,
            "response": {"error": "SKU not found on OTTO"},
        }

        res = execute_deactivation(
            self.db,
            account="XL",
            raw_eans=["4070863568500"],
            client_factory=lambda acc: mock_client,
        )
        self.assertEqual(res["otto_accepted_count"], 0)
        self.assertEqual(res["otto_failed_count"], 1)
        self.assertEqual(res["mappings_reset_count"], 1)
        self.assertEqual(res["drip_removed_count"], 1)

        # Plan had 0 items left -> cleanly cancelled
        self.db.refresh(plan)
        self.assertEqual(plan.total_products, 0)
        self.assertEqual(plan.status, models.PlanStatus.CANCELLED)

        m = self.db.query(models.ProductMapping).filter_by(account_name=models.AccountType.XL, product_ean="4070863568500").one()
        self.assertEqual(m.status, "Not Mapped")
        self.assertIsNone(m.category_id)


if __name__ == "__main__":
    unittest.main()

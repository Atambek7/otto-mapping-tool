from __future__ import annotations

import asyncio
import datetime
import unittest
from unittest.mock import AsyncMock, patch

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import models
from routers.mapping import (
    AttributeMappingBulk,
    ProductDetailsUpdate,
    save_attributes_bulk,
    update_product_details,
)
from routers.publish_pipeline import PipelinePreviewRequest, preview_pipeline
from services.executors.batch_file import BatchExportExecutor


class RepublishFlowTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite:///:memory:")
        models.Base.metadata.create_all(
            bind=self.engine,
            tables=[
                models.ProductMapping.__table__,
                models.ProductAttribute.__table__,
                models.FactoryProductExclusion.__table__,
                models.PublishPlan.__table__,
                models.PublishQueueItem.__table__,
            ],
        )
        self.Session = sessionmaker(bind=self.engine)
        self.db = self.Session()
        self.db.add_all([
            models.ProductMapping(
                product_ean="4071000000101",
                factory_id="504180",
                account_name=models.AccountType.JV,
                category_id="Sofa",
                status="Published",
                needs_republish=False,
                product_name="Old Sofa Title",
                price="999",
            ),
            models.ProductMapping(
                product_ean="4071000000102",
                factory_id="504180",
                account_name=models.AccountType.JV,
                category_id="Sofa",
                status="Published",
                needs_republish=False,
                product_name="Untouched Published Sofa",
                price="1099",
            ),
        ])
        self.db.commit()

    def tearDown(self) -> None:
        self.db.close()
        self.engine.dispose()

    def test_price_only_edit_does_not_mark_needs_republish_but_title_and_attrs_do(self) -> None:
        # 1. Price-only update via product-details must NOT set needs_republish
        asyncio.run(
            update_product_details(
                ProductDetailsUpdate(
                    product_ean="4071000000101",
                    account="JV",
                    factory_id="504180",
                    price="1199.99",
                ),
                db=self.db,
            )
        )
        m1 = self.db.query(models.ProductMapping).filter_by(product_ean="4071000000101").one()
        self.assertEqual(m1.status, "Published")
        self.assertFalse(m1.needs_republish)

        # 2. Price-only update via attributes/bulk must NOT set needs_republish
        asyncio.run(
            save_attributes_bulk(
                AttributeMappingBulk(
                    product_eans=["4071000000101"],
                    account="JV",
                    factory_id="504180",
                    price="1299.99",
                ),
                db=self.db,
            )
        )
        self.db.refresh(m1)
        self.assertEqual(m1.status, "Published")
        self.assertFalse(m1.needs_republish)

        # 3. Title update via product-details MUST keep Published and set needs_republish=True
        asyncio.run(
            update_product_details(
                ProductDetailsUpdate(
                    product_ean="4071000000101",
                    account="JV",
                    factory_id="504180",
                    product_name="Updated Sofa Title",
                ),
                db=self.db,
            )
        )
        self.db.refresh(m1)
        self.assertEqual(m1.status, "Published")
        self.assertTrue(m1.needs_republish)

        # 4. Attributes bulk update MUST keep Published (not downgrade to Ready/Error) and keep needs_republish=True
        m1.needs_republish = False
        self.db.commit()
        with patch("services.categories_repo.get_allowed_attribute_names", return_value=["Farbe"]), \
             patch("services.validator.validate_product", return_value=["Missing required"]), \
             patch("services.validator.get_missing_required_attributes", return_value=["Material"]):
            asyncio.run(
                save_attributes_bulk(
                    AttributeMappingBulk(
                        product_eans=["4071000000101"],
                        account="JV",
                        factory_id="504180",
                        attributes={"Farbe": "Beige"},
                    ),
                    db=self.db,
                )
            )
        self.db.refresh(m1)
        self.assertEqual(m1.status, "Published")
        self.assertTrue(m1.needs_republish)

    def test_drip_preview_includes_republish_even_with_exclude_published_and_clears_on_publish(self) -> None:
        m1 = self.db.query(models.ProductMapping).filter_by(product_ean="4071000000101").one()
        m1.needs_republish = True
        self.db.commit()

        class _AuthOk:
            status = "ok"
            eans = ["4071000000101", "4071000000102"]
            error_message = None

        with patch("routers.publish_pipeline.get_authoritative_factory_eans", new=AsyncMock(return_value=_AuthOk())), \
             patch("routers.publish_pipeline._partition_legal_eligible_mappings", side_effect=lambda db, acc, ms: (ms, {}, [])):
            preview = asyncio.run(
                preview_pipeline(
                    "504180",
                    PipelinePreviewRequest(
                        account_name=models.AccountType.JV,
                        days=3,
                        exclude_published=True,
                        anti_collision_enabled=False,
                    ),
                    db=self.db,
                )
            )

        self.assertEqual(preview["total_products"], 1)
        self.assertEqual(preview["republish_products"], 1)
        self.assertEqual(preview["already_published"], 1)

        # Executing batch_file publish clears needs_republish back to False
        plan = models.PublishPlan(
            factory_id="504180",
            account_name=models.AccountType.JV,
            total_products=1,
            total_days=1,
            daily_time="10:00",
        )
        self.db.add(plan)
        self.db.flush()
        q_item = models.PublishQueueItem(
            plan_id=plan.id,
            account_name=models.AccountType.JV,
            product_ean="4071000000101",
            category_id="Sofa",
            scheduled_day=1,
            scheduled_date=datetime.datetime.now(datetime.timezone.utc),
            status=models.QueueItemStatus.PENDING,
        )
        self.db.add(q_item)
        self.db.commit()

        BatchExportExecutor().publish_batch(plan=plan, items=[q_item], db=self.db)
        self.db.refresh(m1)
        self.assertEqual(m1.status, "Published")
        self.assertFalse(m1.needs_republish)


if __name__ == "__main__":
    unittest.main()

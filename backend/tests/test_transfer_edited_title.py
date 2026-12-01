import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import models
from routers.mapping import transfer_to_account, TransferAccountRequest
from services import aftercool_twin


class TestTransferEditedTitle(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
        models.Base.metadata.create_all(bind=self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.db = self.Session()

        aftercool_twin._FACTORY_ITEMS_CACHE.clear()
        aftercool_twin._FACTORY_EAN_TO_NAME_CACHE.clear()
        aftercool_twin._FACTORY_PRODUCT_INDEX_CACHE.clear()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_transfer_matches_twin_when_jv_title_was_edited_and_copies_sanitized_title(self):
        src_ean = "4071489000001"
        tgt_ean = "4071489999999"
        orig_aftercool_title = "Klassisches Designer Sofa 3-Sitzer Beige Holzgestell"
        edited_jv_title = "JV Möbel Designer Sofa 3-Sitzer Beige"

        src_mapping = models.ProductMapping(
            product_ean=src_ean,
            factory_id="501234",
            account_name="JV",
            category_id="Sofa",
            product_name=edited_jv_title,
            has_ai_title=True,
            price="1299.99",
            has_manual_price=True,
            price_af="1199.00",
            status="Ready",
        )
        self.db.add(src_mapping)
        self.db.add(
            models.ProductAttribute(
                product_ean=src_ean,
                account_name="JV",
                attribute_name="Farbe",
                attribute_value="Beige",
            )
        )
        self.db.commit()

        req = TransferAccountRequest(
            product_eans=[src_ean],
            factory_id="501234",
            target_factory_id="481234",
            source_account="JV",
            target_account="XL",
            copy_categories=True,
            copy_attributes=True,
        )

        norm_title = aftercool_twin._normalize_title(orig_aftercool_title)
        target_index = (
            {norm_title: [{"ean": tgt_ean, "name": orig_aftercool_title, "price": "1199.00", "image_key": "a.jpg"}]},
            {tgt_ean: {"ean": tgt_ean, "name": orig_aftercool_title, "price": "1199.00", "image_key": "a.jpg"}},
        )
        source_index = (
            {norm_title: [{"ean": src_ean, "name": orig_aftercool_title, "price": "1199.00", "image_key": "a.jpg"}]},
            {src_ean: {"ean": src_ean, "name": orig_aftercool_title, "price": "1199.00", "image_key": "a.jpg"}},
        )

        async def fake_index(fid, acc, force_refresh=False):
            return target_index if acc == "XL" else source_index

        with (
            patch("services.factory_exclusions.require_factory_eans_allowed"),
            patch("services.factory_exclusions.lock_and_require_factory_eans_allowed"),
            patch("services.aftercool_twin.get_factory_product_index", new=AsyncMock(side_effect=fake_index)),
            patch("services.categories_repo.get_allowed_attribute_names", return_value=None),
            patch("services.validator.validate_product", return_value=[]),
        ):
            res = asyncio.run(transfer_to_account(req, db=self.db))

        self.assertEqual(res["transferred_count"], 1)
        self.assertEqual(res["unresolved_twins_count"], 0)
        self.assertEqual(res["ready_count"], 1)

        tgt_mapping = (
            self.db.query(models.ProductMapping)
            .filter_by(product_ean=tgt_ean, account_name="XL")
            .one()
        )
        self.assertEqual(tgt_mapping.category_id, "Sofa")
        self.assertEqual(tgt_mapping.product_name, "XL Möbel Designer Sofa 3-Sitzer Beige")
        self.assertTrue(tgt_mapping.has_ai_title)
        self.assertEqual(tgt_mapping.price, "1299.99")
        self.assertTrue(tgt_mapping.has_manual_price)
        self.assertEqual(tgt_mapping.status, "Ready")

        tgt_attrs = {
            a.attribute_name: a.attribute_value
            for a in self.db.query(models.ProductAttribute)
            .filter_by(product_ean=tgt_ean, account_name="XL")
            .all()
        }
        self.assertEqual(tgt_attrs.get("Farbe"), "Beige")
        self.assertEqual(tgt_attrs.get("Marke"), "XLMOEBEL")

    def test_transfer_disambiguates_duplicate_titles_by_price_and_image(self):
        dup_title = "Eleganter Beiges Holz 2x 3-Sitzer Sofa Sessel Textilbezug Wohnbereich"
        norm_title = aftercool_twin._normalize_title(dup_title)

        # Two JV products with identical title, different prices & images (and reversed order in XL)
        self.db.add_all([
            models.ProductMapping(
                product_ean="JV_1",
                factory_id="504521",
                account_name="JV",
                category_id="Sofa_A",
                product_name="Edited Sofa A",
                price="4599.99",
                price_af="4599.99",
                status="Ready",
            ),
            models.ProductMapping(
                product_ean="JV_2",
                factory_id="504521",
                account_name="JV",
                category_id="Sofa_B",
                product_name="Edited Sofa B",
                price="4549.99",
                price_af="4549.99",
                status="Ready",
            ),
        ])
        self.db.commit()

        # Even if image_key is None, title + price alone disambiguates cleanly
        target_index = (
            {
                norm_title: [
                    {"ean": "XL_B", "name": dup_title, "price": "4549.99", "image_key": None},
                    {"ean": "XL_A", "name": dup_title, "price": "4599.99", "image_key": None},
                ]
            },
            {},
        )
        source_index = (
            {},
            {
                "JV_1": {"ean": "JV_1", "name": dup_title, "price": "4599.99", "image_key": None},
                "JV_2": {"ean": "JV_2", "name": dup_title, "price": "4549.99", "image_key": None},
            },
        )

        async def fake_index(fid, acc, force_refresh=False):
            return target_index if acc == "XL" else source_index

        req = TransferAccountRequest(
            product_eans=["JV_1", "JV_2"],
            factory_id="504521",
            target_factory_id="483580",
            source_account="JV",
            target_account="XL",
            copy_categories=True,
            copy_attributes=True,
        )

        with (
            patch("services.factory_exclusions.require_factory_eans_allowed"),
            patch("services.factory_exclusions.lock_and_require_factory_eans_allowed"),
            patch("services.aftercool_twin.get_factory_product_index", new=AsyncMock(side_effect=fake_index)),
            patch("services.categories_repo.get_allowed_attribute_names", return_value=None),
            patch("services.validator.validate_product", return_value=[]),
        ):
            res = asyncio.run(transfer_to_account(req, db=self.db))

        self.assertEqual(res["transferred_count"], 2)
        self.assertEqual(res["unresolved_twins_count"], 0)

        xl_a = self.db.query(models.ProductMapping).filter_by(product_ean="XL_A", account_name="XL").one()
        xl_b = self.db.query(models.ProductMapping).filter_by(product_ean="XL_B", account_name="XL").one()
        self.assertEqual(xl_a.category_id, "Sofa_A")
        self.assertEqual(xl_a.product_name, "Edited Sofa A")
        self.assertEqual(xl_b.category_id, "Sofa_B")
        self.assertEqual(xl_b.product_name, "Edited Sofa B")

    def test_get_factory_product_index_keeps_all_eans_with_same_title(self):
        async def fake_iter_products(*args, **kwargs):
            yield [
                SimpleNamespace(ean="111", name="Same Title", price="100.00", price_af="100.00", image_url="https://img/1.jpg"),
                SimpleNamespace(ean="222", name="Same Title", price="200.00", price_af="200.00", image_url="https://img/2.jpg"),
            ]

        with patch("services.aftercool_service.iter_products", side_effect=fake_iter_products):
            by_name, by_ean = asyncio.run(aftercool_twin.get_factory_product_index("501234", "JV"))

        self.assertEqual(len(by_name["same title"]), 2)
        self.assertEqual(by_ean["111"]["price"], "100.00")
        self.assertEqual(by_ean["222"]["price"], "200.00")


if __name__ == "__main__":
    unittest.main()

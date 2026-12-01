from __future__ import annotations

import io
from pathlib import Path
import tempfile
import unittest

from PIL import Image

from services.image_processor import (
    ImageNormalizationError,
    MIN_LONG_SIDE,
    MIN_SHORT_SIDE,
    PUBLIC_MEDIA_FILENAME_RE,
    ensure_image_min_dimensions,
    normalize_candidate_images,
    normalize_single_image,
    validate_remote_image_url,
)


def _jpeg_bytes(size: tuple[int, int], *, mode: str = "RGB", fmt: str = "JPEG") -> bytes:
    buf = io.BytesIO()
    color = (200, 120, 40, 128) if mode == "RGBA" else (200, 120, 40)
    Image.new(mode, size, color=color).save(buf, format=fmt)
    return buf.getvalue()


class ImageProcessorTests(unittest.TestCase):
    def test_valid_image_is_untouched_and_small_image_is_upscaled_without_skip(self) -> None:
        small_bytes = _jpeg_bytes((640, 236))
        large_bytes = _jpeg_bytes((1280, 851))
        rgba_png_bytes = _jpeg_bytes((400, 400), mode="RGBA", fmt="PNG")

        fixtures = {
            "https://cdn.example/b1.jpg": large_bytes,
            "https://cdn.example/FarbmusterST.jpg": small_bytes,
            "https://cdn.example/swatch.png": rgba_png_bytes,
        }

        with tempfile.TemporaryDirectory() as tmpdir:
            storage = Path(tmpdir)
            for account in ("JV", "XL"):
                result = normalize_candidate_images(
                    account=account,
                    urls=list(fixtures.keys()),
                    public_base_url="https://omt.automatonsoft.de",
                    storage_dir=storage,
                    fetcher=fixtures.__getitem__,
                )
                # Large valid image keeps original URL untouched
                large_entry = result["https://cdn.example/b1.jpg"]
                self.assertFalse(large_entry["upscaled"])
                self.assertEqual(large_entry["normalizedUrl"], "https://cdn.example/b1.jpg")
                self.assertEqual(large_entry["originalSize"], [1280, 851])

                # Small 640x236 banner is upscaled cleanly with aspect ratio preserved
                small_entry = result["https://cdn.example/FarbmusterST.jpg"]
                self.assertTrue(small_entry["upscaled"])
                self.assertTrue(small_entry["normalizedUrl"].startswith("https://omt.automatonsoft.de/restart/media/upscaled_"))
                self.assertTrue(PUBLIC_MEDIA_FILENAME_RE.fullmatch(small_entry["filename"]))
                self.assertGreaterEqual(max(small_entry["finalSize"]), MIN_LONG_SIDE)
                self.assertGreaterEqual(min(small_entry["finalSize"]), MIN_SHORT_SIDE)
                fw, fh = small_entry["finalSize"]
                self.assertAlmostEqual(fw / fh, 640 / 236, delta=0.05)

                # Saved file exists and matches finalSize
                saved_path = storage / small_entry["filename"]
                self.assertTrue(saved_path.is_file())
                with Image.open(saved_path) as saved_img:
                    self.assertEqual(saved_img.size, (fw, fh))
                    self.assertEqual(saved_img.mode, "RGB")

                # Transparent PNG also converts cleanly to white-backed JPEG
                png_entry = result["https://cdn.example/swatch.png"]
                self.assertTrue(png_entry["upscaled"])
                self.assertGreaterEqual(max(png_entry["finalSize"]), MIN_LONG_SIDE)
                self.assertGreaterEqual(min(png_entry["finalSize"]), MIN_SHORT_SIDE)

    def test_ensure_image_min_dimensions_boundary_exact(self) -> None:
        img = Image.new("RGB", (1000, 500), color="white")
        out, upscaled, orig = ensure_image_min_dimensions(img)
        self.assertFalse(upscaled)
        self.assertEqual(orig, (1000, 500))
        self.assertEqual(out.size, (1000, 500))

    def test_rejects_unsafe_urls_and_corrupt_bytes(self) -> None:
        for bad_url in (
            "http://cdn.example/a.jpg",
            "https://127.0.0.1/a.jpg",
            "https://localhost/a.jpg",
            "https://user:pass@cdn.example/a.jpg",
        ):
            with self.assertRaises(ImageNormalizationError):
                validate_remote_image_url(bad_url)

        with tempfile.TemporaryDirectory() as tmpdir:
            with self.assertRaises(ImageNormalizationError) as raised:
                normalize_candidate_images(
                    account="JV",
                    urls=["https://cdn.example/broken.jpg"],
                    public_base_url="https://omt.automatonsoft.de",
                    storage_dir=tmpdir,
                    fetcher=lambda _u: b"not-an-image",
                )
            self.assertEqual(raised.exception.code, "IMAGE_CORRUPT_OR_UNREADABLE")

    def test_public_media_filename_regex_prevents_traversal(self) -> None:
        valid = "upscaled_JV_0123456789ab_fedcba987654.jpg"
        self.assertIsNotNone(PUBLIC_MEDIA_FILENAME_RE.fullmatch(valid))
        for invalid in (
            "../etc/passwd",
            "upscaled_XX_0123456789ab_fedcba987654.jpg",
            "upscaled_JV_0123456789ab_fedcba987654.png",
            "arbitrary.jpg",
        ):
            self.assertIsNone(PUBLIC_MEDIA_FILENAME_RE.fullmatch(invalid))

    def test_xl_aftercool_mirrors_only_hero_image_and_leaves_otto_direct_and_jv_untouched(self) -> None:
        from PIL import ImageDraw
        from runtime_mode import RuntimeConfig, RuntimeMode
        from services.preparation_orchestrator import normalize_preparation_images

        def asym_jpeg(left_rgb: tuple[int, int, int], right_rgb: tuple[int, int, int]) -> bytes:
            img = Image.new("RGB", (1200, 800), color=left_rgb)
            draw = ImageDraw.Draw(img)
            draw.rectangle([600, 0, 1199, 799], fill=right_rgb)
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=95)
            return buf.getvalue()

        hero_url = "https://cdn.example/af_hero.jpg"
        gallery_url = "https://cdn.example/af_gallery2.jpg"
        portal_url = "https://i.otto.de/i/otto/abc123"
        fixtures = {
            hero_url: asym_jpeg((220, 30, 30), (30, 30, 220)),
            gallery_url: asym_jpeg((30, 220, 30), (220, 220, 30)),
            portal_url: asym_jpeg((200, 200, 200), (20, 20, 20)),
        }

        with tempfile.TemporaryDirectory() as tmpdir:
            cfg = RuntimeConfig(
                mode=RuntimeMode.PRODUCTION,
                image_normalization_enabled=True,
                public_base_url="https://omt.automatonsoft.de",
                media_storage_dir=tmpdir,
            )
            # 1. XL + AFTERCOOL: only hero image is mirrored; gallery2 stays untouched
            xl_res = normalize_preparation_images(
                context={"observed_sku": "old-sku", "source_type": "AFTERCOOL", "catalog_image_url": hero_url},
                account="XL",
                config=cfg,
                otto_product={},
                aftercool={"image_urls": [hero_url, gallery_url]},
                aftercool_gallery={"image_urls": [hero_url, gallery_url]},
                fetcher=fixtures.__getitem__,
            )
            self.assertTrue(xl_res[hero_url]["mirrored"])
            self.assertFalse(xl_res[hero_url]["upscaled"])
            self.assertTrue(xl_res[hero_url]["normalizedUrl"].startswith("https://omt.automatonsoft.de/restart/media/upscaled_XL_"))
            self.assertFalse(xl_res[gallery_url]["mirrored"])
            self.assertEqual(xl_res[gallery_url]["normalizedUrl"], gallery_url)
            with Image.open(Path(tmpdir) / xl_res[hero_url]["filename"]) as mirrored_img:
                # Left half was red (220,30,30), right half blue (30,30,220); mirrored => left is blue, right is red
                left_px = mirrored_img.getpixel((100, 400))
                right_px = mirrored_img.getpixel((1100, 400))
                self.assertGreater(left_px[2], left_px[0])
                self.assertGreater(right_px[0], right_px[2])

            # 2. JV + AFTERCOOL: hero is NOT mirrored
            jv_res = normalize_preparation_images(
                context={"observed_sku": "old-sku", "source_type": "AFTERCOOL", "catalog_image_url": hero_url},
                account="JV",
                config=cfg,
                otto_product={},
                aftercool={"image_urls": [hero_url, gallery_url]},
                aftercool_gallery={"image_urls": [hero_url, gallery_url]},
                fetcher=fixtures.__getitem__,
            )
            self.assertFalse(jv_res[hero_url]["mirrored"])
            self.assertEqual(jv_res[hero_url]["normalizedUrl"], hero_url)

            # 3. XL + OTTO_DIRECT: hero is NOT mirrored
            direct_res = normalize_preparation_images(
                context={"observed_sku": "old-sku", "source_type": "OTTO_DIRECT", "catalog_image_url": portal_url},
                account="XL",
                config=cfg,
                otto_product={"mediaAssets": [{"type": "IMAGE", "location": portal_url}]},
                aftercool=None,
                aftercool_gallery=None,
                fetcher=fixtures.__getitem__,
            )
            self.assertFalse(direct_res[portal_url]["mirrored"])
            self.assertEqual(direct_res[portal_url]["normalizedUrl"], portal_url)

    def test_encodes_spaces_and_unicode_in_remote_image_urls(self) -> None:
        raw_url = "https://cdn.example/NEWJOBS_2_GALYA/35/Set 3 tlg.JPG"
        encoded = validate_remote_image_url(raw_url)
        self.assertEqual(encoded, "https://cdn.example/NEWJOBS_2_GALYA/35/Set%203%20tlg.JPG")
        # Already encoded %20 must not be double-encoded
        self.assertEqual(validate_remote_image_url(encoded), encoded)
        # Real control characters are rejected
        with self.assertRaises(ImageNormalizationError):
            validate_remote_image_url("https://cdn.example/bad\npath.jpg")

        buf = io.BytesIO()
        Image.new("RGB", (1200, 800), color="white").save(buf, format="JPEG", quality=90)
        jpg = buf.getvalue()
        fetched_urls: list[str] = []

        def fake_fetch(url: str) -> bytes:
            fetched_urls.append(url)
            return jpg

        with tempfile.TemporaryDirectory() as tmpdir:
            res = normalize_candidate_images(
                account="JV",
                urls=[raw_url],
                public_base_url="https://omt.automatonsoft.de",
                storage_dir=tmpdir,
                fetcher=fake_fetch,
            )
            self.assertEqual(fetched_urls, [encoded])
            self.assertIn(raw_url, res)
            self.assertEqual(res[raw_url]["normalizedUrl"], encoded)

    def test_target_images_canonicalizes_spaces_and_upgrades_trusted_http_hosts(self) -> None:
        from services.preparation_service import _target_images, select_target_image_candidates

        raw_space = "https://varvara.de/NEWJOBS_2_GALYA/35/Set 3 tlg.JPG"
        raw_http = "http://varvara.de/NEWJOBS_2_GALYA/35/x1.JPG"
        raw_untrusted_http = "http://untrusted.invalid/a.jpg"
        selected = select_target_image_candidates(
            {},
            source_type="AFTERCOOL",
            aftercool={"image_urls": [raw_space, raw_http, raw_untrusted_http]},
            otto_source_ref="OTTO:/v5/products/sku1",
        )
        urls = [u for u, _ in selected]
        self.assertEqual(
            urls,
            [
                "https://varvara.de/NEWJOBS_2_GALYA/35/Set%203%20tlg.JPG",
                "https://varvara.de/NEWJOBS_2_GALYA/35/x1.JPG",
            ],
        )

        # Even when upscaled=False and mirrored=False, normalizedUrl is applied
        images, media_assets = _target_images(
            {},
            source_type="AFTERCOOL",
            aftercool={"image_urls": [raw_space]},
            otto_source_ref="OTTO:/v5/products/sku1",
            normalized_images={
                "https://varvara.de/NEWJOBS_2_GALYA/35/Set%203%20tlg.JPG": {
                    "normalizedUrl": "https://varvara.de/NEWJOBS_2_GALYA/35/Set%203%20tlg.JPG",
                    "upscaled": False,
                    "mirrored": False,
                }
            },
        )
        self.assertEqual(media_assets, [{"type": "IMAGE", "location": "https://varvara.de/NEWJOBS_2_GALYA/35/Set%203%20tlg.JPG"}])
        self.assertEqual(images[0]["url"], "https://varvara.de/NEWJOBS_2_GALYA/35/Set%203%20tlg.JPG")

    def test_webp_images_are_converted_to_jpeg_even_when_dimensions_are_large(self) -> None:
        from services.image_processor import IMAGE_NORMALIZER_SOURCE_REF
        from services.preparation_service import _target_images

        webp_rgb = _jpeg_bytes((1200, 900), mode="RGB", fmt="WEBP")
        webp_rgba = _jpeg_bytes((1100, 800), mode="RGBA", fmt="WEBP")
        fixtures = {
            "https://cdn.example/lamp1.webp": webp_rgb,
            "https://cdn.example/lamp2.webp": webp_rgba,
        }
        with tempfile.TemporaryDirectory() as tmpdir:
            storage = Path(tmpdir)
            result = normalize_candidate_images(
                account="JV",
                urls=list(fixtures.keys()),
                public_base_url="https://omt.automatonsoft.de",
                storage_dir=storage,
                fetcher=fixtures.__getitem__,
            )
            for src_url in fixtures:
                entry = result[src_url]
                self.assertFalse(entry["upscaled"])
                self.assertTrue(entry["formatConverted"])
                self.assertTrue(entry["normalizedUrl"].startswith("https://omt.automatonsoft.de/restart/media/upscaled_JV_"))
                self.assertTrue(entry["normalizedUrl"].endswith(".jpg"))
                saved = storage / entry["filename"]
                self.assertTrue(saved.is_file())
                with Image.open(saved) as saved_img:
                    self.assertEqual(saved_img.format, "JPEG")
                    self.assertEqual(saved_img.mode, "RGB")

            images, media_assets = _target_images(
                {},
                source_type="AFTERCOOL",
                aftercool={"image_urls": list(fixtures.keys())},
                otto_source_ref="OTTO:/v5/products/sku-webp",
                normalized_images=result,
            )
            self.assertEqual(len(media_assets), 2)
            self.assertTrue(all(asset["location"].endswith(".jpg") for asset in media_assets))
            self.assertTrue(all(IMAGE_NORMALIZER_SOURCE_REF in img["sourceRefs"] for img in images))

    def test_skip_unavailable_keeps_working_images_and_fails_when_all_broken(self) -> None:
        valid_jpg = _jpeg_bytes((1200, 900), mode="RGB", fmt="JPEG")

        def fetcher(url: str) -> bytes:
            if "broken" in url:
                raise ImageNormalizationError("IMAGE_SOURCE_UNAVAILABLE", "HTTP 404")
            return valid_jpg

        with tempfile.TemporaryDirectory() as tmpdir:
            result = normalize_candidate_images(
                account="JV",
                urls=["https://cdn.example/broken.jpg", "https://cdn.example/good.jpg"],
                public_base_url="https://omt.automatonsoft.de",
                storage_dir=tmpdir,
                fetcher=fetcher,
                skip_unavailable=True,
            )
            self.assertNotIn("https://cdn.example/broken.jpg", result)
            self.assertIn("https://cdn.example/good.jpg", result)

            with self.assertRaises(ImageNormalizationError):
                normalize_candidate_images(
                    account="JV",
                    urls=["https://cdn.example/broken.jpg"],
                    public_base_url="https://omt.automatonsoft.de",
                    storage_dir=tmpdir,
                    fetcher=fetcher,
                    skip_unavailable=True,
                )

    def test_png_or_jpeg_served_at_webp_url_is_hosted_as_jpg(self) -> None:
        png_bytes = _jpeg_bytes((1024, 1024), mode="RGB", fmt="PNG")
        with tempfile.TemporaryDirectory() as tmpdir:
            res = normalize_single_image(
                account="JV",
                source_url="https://cdn.example/BS.2814-Silver.webp",
                public_base_url="https://omt.automatonsoft.de",
                storage_dir=tmpdir,
                fetcher=lambda _u: png_bytes,
            )
            self.assertTrue(res.format_converted)
            self.assertTrue(res.normalized_url.endswith(".jpg"))
            self.assertTrue(Path(tmpdir, res.filename or "").is_file())


if __name__ == "__main__":
    unittest.main()

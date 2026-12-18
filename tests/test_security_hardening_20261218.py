import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main


class SecurityHardening20261218Tests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = self._tmp.name
        self.assets_dir = os.path.join(self.root, "assets")
        self.input_dir = os.path.join(self.assets_dir, "input")
        self.output_dir = os.path.join(self.assets_dir, "output")
        self.local_dir = os.path.join(self.assets_dir, "uploads")
        self.lib_dir = os.path.join(self.assets_dir, "library")
        self.outside_dir = os.path.join(self.root, "outside")
        for d in (self.assets_dir, self.input_dir, self.output_dir, self.local_dir, self.lib_dir, self.outside_dir):
            os.makedirs(d, exist_ok=True)
        self._patches = [
            patch.object(main, "ASSETS_DIR", self.assets_dir),
            patch.object(main, "OUTPUT_DIR", self.output_dir),
            patch.object(main, "OUTPUT_INPUT_DIR", self.input_dir),
            patch.object(main, "OUTPUT_OUTPUT_DIR", self.output_dir),
            patch.object(main, "LOCAL_UPLOAD_DIR", self.local_dir),
            patch.object(main, "ASSET_LIBRARY_DIR", self.lib_dir),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self):
        for p in reversed(self._patches):
            p.stop()
        self._tmp.cleanup()

    def _write_png(self, path: str) -> str:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        Image.new("RGB", (8, 8), (30, 144, 255)).save(path, format="PNG")
        return path

    def test_cors_allows_local_3000_origins_and_blocks_external_origins(self):
        with TestClient(main.app) as client:
            for origin in (
                "http://127.0.0.1:3000",
                "http://localhost:3000",
                "http://192.168.0.106:3000",
                "http://10.0.0.8:3000",
            ):
                resp = client.get("/api/app-info", headers={"Origin": origin})
                self.assertEqual(resp.status_code, 200)
                self.assertEqual(resp.headers.get("access-control-allow-origin"), origin)

            for bad_origin in (
                "https://evil.example.com",
                "http://127.0.0.1:9999",
                "http://localhost:5173",
            ):
                resp = client.get("/api/app-info", headers={"Origin": bad_origin})
                self.assertEqual(resp.status_code, 200)
                self.assertIsNone(resp.headers.get("access-control-allow-origin"))

            # Requests without Origin (e.g. ic-cli / curl) still work normally
            cli_resp = client.get("/api/app-info")
            self.assertEqual(cli_resp.status_code, 200)
            self.assertIn("version", cli_resp.json())

    def test_import_local_image_allows_whitelisted_dir_and_blocks_outside_or_traversal(self):
        allowed_img = self._write_png(os.path.join(self.assets_dir, "sample.png"))
        outside_img = self._write_png(os.path.join(self.outside_dir, "secret.png"))
        symlink_img = os.path.join(self.assets_dir, "escape_link.png")
        try:
            os.symlink(outside_img, symlink_img)
        except OSError:
            symlink_img = ""

        # Allowed path inside assets dir
        normalized = main.normalize_local_image_path(allowed_img)
        self.assertEqual(normalized, os.path.realpath(allowed_img))
        imported = main.import_local_image_file(normalized)
        self.assertTrue(imported["url"].startswith("/assets/input/ai_ref_"))

        # Traversal with .. must be rejected with 403
        for bad in (
            os.path.join(self.assets_dir, "..", "outside", "secret.png"),
            "/Users/yc/Documents/../.ssh/id_rsa.png",
            "file:///Users/yc/Documents/../etc/passwd",
        ):
            with self.assertRaises(HTTPException) as ctx:
                main.normalize_local_image_path(bad)
            self.assertEqual(ctx.exception.status_code, 403)

        # Outside whitelist absolute path must be rejected with 403
        for outside in ("/etc/passwd", outside_img, os.path.join(main.BASE_DIR, "API", "leak.png")):
            with self.assertRaises(HTTPException) as ctx:
                main.normalize_local_image_path(outside)
            self.assertEqual(ctx.exception.status_code, 403)

        # Direct call to import_local_image_file must also enforce whitelist
        with self.assertRaises(HTTPException) as ctx:
            main.import_local_image_file(outside_img)
        self.assertEqual(ctx.exception.status_code, 403)

        # Symlink escaping whitelist must be rejected
        if symlink_img:
            with self.assertRaises(HTTPException) as ctx:
                main.normalize_local_image_path(symlink_img)
            self.assertEqual(ctx.exception.status_code, 403)

        # Endpoint integration check (with same-origin Origin header)
        with TestClient(main.app) as client:
            ok_resp = client.post(
                "/api/ai/import-local-image",
                json={"path": allowed_img},
                headers={"Origin": "http://testserver", "Host": "testserver"},
            )
            self.assertEqual(ok_resp.status_code, 200)
            self.assertEqual(len(ok_resp.json()["files"]), 1)

            bad_resp = client.post(
                "/api/ai/import-local-image",
                json={"path": outside_img},
                headers={"Origin": "http://testserver", "Host": "testserver"},
            )
            self.assertEqual(bad_resp.status_code, 403)


if __name__ == "__main__":
    unittest.main()

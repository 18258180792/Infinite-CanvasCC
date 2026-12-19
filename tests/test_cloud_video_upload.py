import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main

REAL_ASYNC_CLIENT = httpx.AsyncClient
DUMMY_MP4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + (b"\x00" * 64)


class CloudVideoUploadTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        main._CLOUD_VIDEO_UPLOAD_CACHE.clear()
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.assets = self.root / "assets"
        self.output = self.assets / "output"
        self.output.mkdir(parents=True)
        self.env_file = self.root / "api.env"
        self.patches = [
            patch.object(main, "ASSETS_DIR", str(self.assets)),
            patch.object(main, "OUTPUT_OUTPUT_DIR", str(self.output)),
            patch.object(main, "OUTPUT_DIR", str(self.output)),
            patch.object(main, "API_ENV_FILE", str(self.env_file)),
            patch.dict(os.environ, {}, clear=False),
        ]
        for p in self.patches:
            p.start()
        for k in (
            "CLOUD_VIDEO_PRIVATE_UPLOAD_URL",
            "CLOUD_VIDEO_PRIVATE_UPLOAD_TOKEN",
            "CLOUD_VIDEO_PRIVATE_MAX_BYTES",
            "CLOUD_VIDEO_UPLOAD_SERVICE",
        ):
            os.environ.pop(k, None)

    def tearDown(self):
        main._CLOUD_VIDEO_UPLOAD_CACHE.clear()
        for p in reversed(self.patches):
            p.stop()
        self.temp.cleanup()

    def _write_output_file(self, rel_name: str, data: bytes = DUMMY_MP4) -> Path:
        path = self.output / rel_name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def test_brief_upload_error_text_and_filename_sanitization(self):
        html_500 = (
            "<!doctype html><html><head><style>body{color:red}</style>"
            "<title>500 | Internal Server Error</title></head>"
            "<body><script>console.log('x')</script><h1>500 Error</h1></body></html>"
        )
        brief = main._brief_upload_error_text(html_500, limit=180)
        self.assertNotIn("<", brief)
        self.assertNotIn("console.log", brief)
        self.assertIn("500 | Internal Server Error", brief)
        self.assertIn("500 Error", brief)

        self.assertEqual(main._cloud_upload_filename("/tmp/中文 视频 (测试).MP4"), "media.mp4")
        self.assertEqual(main._cloud_upload_filename("/tmp/clip_01_测试.mp4"), "clip_01.mp4")
        self.assertEqual(main._cloud_upload_filename("/tmp/noext"), "noext.bin")

    def test_local_media_path_allows_audio(self):
        audio_path = self._write_output_file("voice_note.mp3", b"ID3\x03\x00\x00\x00")
        resolved = main.local_media_path_for_cloud_upload("/output/voice_note.mp3")
        self.assertEqual(os.path.abspath(resolved), os.path.abspath(str(audio_path)))

        text_path = self._write_output_file("note.txt", b"hello")
        self.assertTrue(text_path.exists())
        with self.assertRaises(HTTPException) as ctx:
            main.local_media_path_for_cloud_upload("/output/note.txt")
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertEqual(ctx.exception.detail, "请选择图片、视频或音频文件再上传云端")

    async def test_tmpfile_link_upload_parses_encoded_url_and_enforces_100mb_limit(self):
        video_path = self._write_output_file("sample_clip.mp4")
        captured = []

        def handler(request: httpx.Request):
            captured.append(request)
            return httpx.Response(
                200,
                json={
                    "fileName": "sample_clip.mp4",
                    "downloadLink": "https://d.tmpfile.link/public/2026-12-16/id/sample clip.mp4",
                    "downloadLinkEncoded": "https://d.tmpfile.link/public/2026-12-16/id/sample%20clip.mp4",
                    "size": len(DUMMY_MP4),
                    "type": "video/mp4",
                },
            )

        with patch.object(
            main.httpx,
            "AsyncClient",
            side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw),
        ):
            res = await main.upload_video_to_tmpfile_link(str(video_path), "/output/sample_clip.mp4")

        self.assertEqual(len(captured), 1)
        self.assertEqual(str(captured[0].url), "https://tmpfile.link/api/upload")
        self.assertEqual(res["service"], "tmpfile.link")
        self.assertEqual(res["expires"], "7 days")
        self.assertEqual(res["url"], "https://d.tmpfile.link/public/2026-12-16/id/sample%20clip.mp4")

        with patch.dict(os.environ, {"TMPFILE_LINK_MAX_BYTES": "10"}):
            with self.assertRaises(HTTPException) as ctx:
                await main.upload_video_to_tmpfile_link(str(video_path), "/output/sample_clip.mp4")
        self.assertEqual(ctx.exception.status_code, 413)
        self.assertIn("100MB", ctx.exception.detail)

    async def test_auto_upload_prefers_tmpfile_caches_and_invalidates_on_change(self):
        video_path = self._write_output_file("auto_clip.mp4")
        calls = []

        def handler(request: httpx.Request):
            calls.append(str(request.url))
            idx = len(calls)
            return httpx.Response(
                200,
                json={
                    "downloadLinkEncoded": f"https://d.tmpfile.link/public/2026-12-16/run-{idx}/auto_clip.mp4",
                },
            )

        with patch.object(
            main.httpx,
            "AsyncClient",
            side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw),
        ):
            first = await main.upload_local_video_to_cloud("/output/auto_clip.mp4", "auto")
            second = await main.upload_local_video_to_cloud("/assets/output/auto_clip.mp4", "auto")
            self.assertEqual(len(calls), 1)
            self.assertEqual(first["service"], "tmpfile.link")
            self.assertEqual(first["url"], second["url"])
            self.assertEqual(second["source"], "/assets/output/auto_clip.mp4")

            # Change file size/mtime -> cache invalidates and uploads again
            video_path.write_bytes(DUMMY_MP4 + b"\x01\x02\x03")
            third = await main.upload_local_video_to_cloud("/output/auto_clip.mp4", "auto")
            self.assertEqual(len(calls), 2)
            self.assertNotEqual(third["url"], first["url"])

    async def test_multi_tier_fallback_to_catbox_and_proxy_direct_retry(self):
        self._write_output_file("fallback_clip.mp4")
        attempts = []

        def handler(request: httpx.Request):
            url = str(request.url)
            attempts.append((url, request.headers.get("user-agent")))
            if "tmpfile.link" in url:
                return httpx.Response(500, text="<html><title>500 Server Error</title></html>")
            if "litterbox.catbox.moe" in url:
                return httpx.Response(500, text="<!doctype html><title>500 | Internal Server Error</title>")
            if "temp.sh" in url:
                return httpx.Response(500, text="<html><h1>500 Internal Server Error</h1></html>")
            if "catbox.moe" in url:
                return httpx.Response(200, text="https://files.catbox.moe/fallback123.mp4\n")
            raise AssertionError(f"Unexpected URL: {url}")

        with patch.object(
            main.httpx,
            "AsyncClient",
            side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw),
        ):
            res = await main.upload_local_video_to_cloud("/output/fallback_clip.mp4", "auto")

        self.assertEqual(res["service"], "catbox")
        self.assertEqual(res["expires"], "permanent")
        self.assertEqual(res["url"], "https://files.catbox.moe/fallback123.mp4")
        self.assertEqual(
            [u for u, _ in attempts],
            [
                "https://tmpfile.link/api/upload",
                "https://litterbox.catbox.moe/resources/internals/api.php",
                "https://temp.sh/upload",
                "https://catbox.moe/user/api.php",
            ],
        )

        # Verify _cloud_upload_post retries with trust_env=False on ProxyError
        trust_env_calls = []

        def proxy_fail_handler(request: httpx.Request):
            if len(trust_env_calls) == 1:
                raise httpx.ProxyError("proxy unreachable")
            return httpx.Response(200, text="https://files.catbox.moe/direct_ok.mp4")

        def make_client(**kw):
            trust_env_calls.append(kw.get("trust_env"))
            return REAL_ASYNC_CLIENT(transport=httpx.MockTransport(proxy_fail_handler), **kw)

        main._CLOUD_VIDEO_UPLOAD_CACHE.clear()
        with patch.dict(os.environ, {"HTTPS_PROXY": "http://127.0.0.1:10808"}), \
             patch.object(main.httpx, "AsyncClient", side_effect=make_client):
            res_direct = await main.upload_local_video_to_cloud("/output/fallback_clip.mp4", "catbox")
        self.assertEqual(trust_env_calls, [True, False])
        self.assertEqual(res_direct["url"], "https://files.catbox.moe/direct_ok.mp4")

    async def test_tmpfile_prefers_direct_and_enforces_wall_timeout(self):
        video_path = self._write_output_file("direct_pref_clip.mp4")

        # 1. With HTTPS_PROXY set, tmpfile.link tries trust_env=False first, then falls back to trust_env=True on ReadTimeout
        seen_trust_env = []

        def direct_timeout_then_proxy_ok(request: httpx.Request):
            if len(seen_trust_env) == 1:
                raise httpx.ReadTimeout("direct timed out")
            return httpx.Response(
                200,
                json={"downloadLinkEncoded": "https://d.tmpfile.link/public/2026-12-16/proxy/direct_pref_clip.mp4"},
            )

        def make_client(**kw):
            seen_trust_env.append(kw.get("trust_env"))
            return REAL_ASYNC_CLIENT(transport=httpx.MockTransport(direct_timeout_then_proxy_ok), **kw)

        with patch.dict(os.environ, {"HTTPS_PROXY": "http://127.0.0.1:10808"}), \
             patch.object(main.httpx, "AsyncClient", side_effect=make_client):
            res = await main.upload_video_to_tmpfile_link(str(video_path), "/output/direct_pref_clip.mp4")
        self.assertEqual(seen_trust_env, [False, True])
        self.assertEqual(res["url"], "https://d.tmpfile.link/public/2026-12-16/proxy/direct_pref_clip.mp4")

        # 2. _cloud_upload_post enforces total_timeout via asyncio.wait_for: retries fallback on timeout and raises ReadTimeout if all time out
        class HangingAsyncClient:
            def __init__(self, *, mode_log, succeed_on_second=False, **kw):
                self.mode_log = mode_log
                self.succeed_on_second = succeed_on_second
                self.trust_env = kw.get("trust_env")

            async def __aenter__(self):
                return self

            async def __aexit__(self, exc_type, exc, tb):
                return False

            async def post(self, url, **kwargs):
                self.mode_log.append(self.trust_env)
                if self.succeed_on_second and len(self.mode_log) == 2:
                    return httpx.Response(200, json={"downloadLinkEncoded": "https://d.tmpfile.link/ok.mp4"})
                await asyncio.sleep(5.0)
                return httpx.Response(200)

        retry_modes = []
        with patch.dict(os.environ, {"HTTPS_PROXY": "http://127.0.0.1:10808"}), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: HangingAsyncClient(mode_log=retry_modes, succeed_on_second=True, **kw)):
            ok_resp = await main._cloud_upload_post(
                "https://tmpfile.link/api/upload",
                file_field="file",
                path=str(video_path),
                content_type="video/mp4",
                prefer_direct=True,
                total_timeout=0.05,
            )
        self.assertEqual(retry_modes, [False, True])
        self.assertEqual(ok_resp.status_code, 200)

        all_timeout_modes = []
        with patch.dict(os.environ, {}, clear=False), \
             patch.object(main.urllib.request, "getproxies", return_value={}):
            for k in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
                os.environ.pop(k, None)
            with patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: HangingAsyncClient(mode_log=all_timeout_modes, succeed_on_second=False, **kw)):
                with self.assertRaises(httpx.ReadTimeout):
                    await main._cloud_upload_post(
                        "https://tmpfile.link/api/upload",
                        file_field="file",
                        path=str(video_path),
                        content_type="video/mp4",
                        prefer_direct=True,
                        total_timeout=0.05,
                    )
        self.assertEqual(all_timeout_modes, [False])

        sys_proxy_modes = []
        with patch.dict(os.environ, {}, clear=False), \
             patch.object(main.urllib.request, "getproxies", return_value={"https": "http://127.0.0.1:10808"}):
            for k in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
                os.environ.pop(k, None)
            with patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: HangingAsyncClient(mode_log=sys_proxy_modes, succeed_on_second=True, **kw)):
                ok_sys = await main._cloud_upload_post(
                    "https://tmpfile.link/api/upload",
                    file_field="file",
                    path=str(video_path),
                    content_type="video/mp4",
                    prefer_direct=True,
                    total_timeout=0.05,
                )
        self.assertEqual(sys_proxy_modes, [False, True])
        self.assertEqual(ok_sys.status_code, 200)

    async def test_private_cloud_unconfigured_503_and_auto_omits_private_cloud(self):
        video_path = self._write_output_file("unconfigured_clip.mp4")
        with self.assertRaises(HTTPException) as ctx:
            await main.upload_video_to_private_cloud(str(video_path), "/output/unconfigured_clip.mp4")
        self.assertEqual(ctx.exception.status_code, 503)
        self.assertIn("未配置私有云端上传地址", ctx.exception.detail)

        def all_fail(request: httpx.Request):
            return httpx.Response(500, text="server error")

        with patch.object(
            main.httpx,
            "AsyncClient",
            side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(all_fail), **kw),
        ):
            with self.assertRaises(HTTPException) as auto_ctx:
                await main.upload_local_video_to_cloud("/output/unconfigured_clip.mp4", "auto")
        self.assertEqual(auto_ctx.exception.status_code, 502)
        self.assertNotIn("private-cloud", auto_ctx.exception.detail)

    async def test_private_cloud_reads_api_env_streams_raw_bytes_and_supports_aliases(self):
        video_path = self._write_output_file("中文 私有片段.mp4")
        self.env_file.write_text(
            "CLOUD_VIDEO_PRIVATE_UPLOAD_URL=https://media-worker.example.dev/upload\n"
            "CLOUD_VIDEO_PRIVATE_UPLOAD_TOKEN=tok-secret-123\n"
            "CLOUD_VIDEO_PRIVATE_MAX_BYTES=1048576\n",
            encoding="utf-8",
        )
        self.assertEqual(main._private_cloud_upload_url(), "https://media-worker.example.dev/upload")
        self.assertEqual(main._private_cloud_upload_token(), "tok-secret-123")
        self.assertEqual(main._private_cloud_upload_max_bytes(), 1048576)

        captured = []

        def handler(request: httpx.Request):
            captured.append({
                "method": request.method,
                "url": str(request.url),
                "headers": dict(request.headers),
                "body": request.content,
            })
            if len(captured) == 1:
                return httpx.Response(200, json={"url": "https://cdn.r2.example.dev/media/1.mp4"})
            return httpx.Response(
                200,
                json={
                    "url": "https://cdn.r2.example.dev/media/2.mp4",
                    "expires": "48h",
                    "service": "cloudflare-kv",
                },
            )

        with patch.object(
            main.httpx,
            "AsyncClient",
            side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw),
        ):
            res_default = await main.upload_video_to_private_cloud(str(video_path), "/output/中文 私有片段.mp4")
            self.assertEqual(res_default["url"], "https://cdn.r2.example.dev/media/1.mp4")
            self.assertEqual(res_default["expires"], "24h")
            self.assertEqual(res_default["service"], "cloudflare-r2")
            self.assertEqual(res_default["name"], "中文 私有片段.mp4")

            req = captured[0]
            self.assertEqual(req["method"], "POST")
            self.assertEqual(req["url"], "https://media-worker.example.dev/upload")
            self.assertEqual(req["headers"].get("authorization"), "Bearer tok-secret-123")
            self.assertEqual(req["headers"].get("content-type"), "video/mp4")
            self.assertEqual(req["headers"].get("x-file-name"), "media.mp4")
            self.assertEqual(req["headers"].get("content-length"), str(len(DUMMY_MP4)))
            self.assertEqual(req["headers"].get("user-agent"), main._CLOUD_UPLOAD_USER_AGENT)
            self.assertEqual(req["body"], DUMMY_MP4)

            for idx, alias in enumerate(("private", "r2", "cloudflare", "cloudflare-r2", "cloudflare-kv", "cf")):
                res_alias = await main.upload_local_video_to_cloud("/output/中文 私有片段.mp4", alias)
                self.assertEqual(res_alias["service"], "cloudflare-kv")
                self.assertEqual(res_alias["expires"], "48h")
                self.assertEqual(len(captured), 2 + idx)

    async def test_private_cloud_auto_priority_413_fallback_and_cache_invalidation(self):
        self._write_output_file("cache_switch.mp4")
        calls = []

        def handler(request: httpx.Request):
            url = str(request.url)
            calls.append(url)
            if "media-worker.example.dev" in url:
                return httpx.Response(200, json={"url": "https://cdn.r2.example.dev/private.mp4", "service": "cloudflare-r2"})
            if "tmpfile.link" in url:
                return httpx.Response(200, json={"downloadLinkEncoded": "https://d.tmpfile.link/public.mp4"})
            raise AssertionError(f"Unexpected URL: {url}")

        with patch.object(
            main.httpx,
            "AsyncClient",
            side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw),
        ):
            # 1) Unconfigured -> auto hits tmpfile.link and caches it
            res1 = await main.upload_local_video_to_cloud("/output/cache_switch.mp4", "auto")
            self.assertEqual(res1["service"], "tmpfile.link")
            self.assertEqual(calls, ["https://tmpfile.link/api/upload"])

            # 2) Write API/.env dynamically -> cache key includes private URL so auto immediately picks private-cloud
            self.env_file.write_text(
                "CLOUD_VIDEO_PRIVATE_UPLOAD_URL=https://media-worker.example.dev/upload\n"
                "CLOUD_VIDEO_PRIVATE_UPLOAD_TOKEN=dyn-tok\n",
                encoding="utf-8",
            )
            res2 = await main.upload_local_video_to_cloud("/output/cache_switch.mp4", "auto")
            self.assertEqual(res2["service"], "cloudflare-r2")
            self.assertEqual(res2["url"], "https://cdn.r2.example.dev/private.mp4")
            self.assertEqual(calls, ["https://tmpfile.link/api/upload", "https://media-worker.example.dev/upload"])

            # 3) File exceeds CLOUD_VIDEO_PRIVATE_MAX_BYTES -> 413 cleanly falls back to tmpfile.link
            main._CLOUD_VIDEO_UPLOAD_CACHE.clear()
            self.env_file.write_text(
                "CLOUD_VIDEO_PRIVATE_UPLOAD_URL=https://media-worker.example.dev/upload\n"
                "CLOUD_VIDEO_PRIVATE_MAX_BYTES=10\n",
                encoding="utf-8",
            )
            res3 = await main.upload_local_video_to_cloud("/output/cache_switch.mp4", "auto")
            self.assertEqual(res3["service"], "tmpfile.link")
            self.assertEqual(calls[-1], "https://tmpfile.link/api/upload")

    async def test_private_cloud_prefers_proxy_then_direct_and_respects_env_override(self):
        video_path = self._write_output_file("private_proxy.mp4")
        self.env_file.write_text(
            "CLOUD_VIDEO_PRIVATE_UPLOAD_URL=https://media-worker.example.dev/upload\n",
            encoding="utf-8",
        )
        seen_trust_env = []

        def handler_default(request: httpx.Request):
            if len(seen_trust_env) == 1:
                raise httpx.ReadTimeout("proxy timed out")
            return httpx.Response(200, json={"url": "https://cdn.r2.example.dev/via_direct_fallback.mp4"})

        def make_client(**kw):
            seen_trust_env.append(kw.get("trust_env"))
            return REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler_default), **kw)

        # Default (with proxy configured): proxy-first (True), then direct fallback (False)
        with patch.dict(os.environ, {"HTTPS_PROXY": "http://127.0.0.1:10808"}), \
             patch.object(main.httpx, "AsyncClient", side_effect=make_client):
            res = await main.upload_video_to_private_cloud(str(video_path), "/output/private_proxy.mp4")

        self.assertEqual(seen_trust_env, [True, False])
        self.assertEqual(res["url"], "https://cdn.r2.example.dev/via_direct_fallback.mp4")

        # Explicit opt-in CLOUD_VIDEO_PRIVATE_PREFER_DIRECT=1: direct-first (False), then proxy fallback (True)
        seen_override_trust_env = []
        self.env_file.write_text(
            "CLOUD_VIDEO_PRIVATE_UPLOAD_URL=https://media-worker.example.dev/upload\n"
            "CLOUD_VIDEO_PRIVATE_PREFER_DIRECT=1\n",
            encoding="utf-8",
        )

        def handler_override(request: httpx.Request):
            if len(seen_override_trust_env) == 1:
                raise httpx.ReadTimeout("direct timed out")
            return httpx.Response(200, json={"url": "https://cdn.r2.example.dev/via_proxy_fallback.mp4"})

        def make_override_client(**kw):
            seen_override_trust_env.append(kw.get("trust_env"))
            return REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler_override), **kw)

        with patch.dict(os.environ, {"HTTPS_PROXY": "http://127.0.0.1:10808"}), \
             patch.object(main.httpx, "AsyncClient", side_effect=make_override_client):
            res_override = await main.upload_video_to_private_cloud(str(video_path), "/output/private_proxy.mp4")

        self.assertEqual(seen_override_trust_env, [False, True])
        self.assertEqual(res_override["url"], "https://cdn.r2.example.dev/via_proxy_fallback.mp4")

    def test_probe_local_video_dimensions_iso_bmff_normal_and_rotated(self):
        import struct
        import tempfile

        def make_mp4(width: int, height: int, rotate_90: bool = False) -> bytes:
            if rotate_90:
                matrix = struct.pack(">9i", 0, 1 << 16, 0, -(1 << 16), 0, 0, 0, 0, 1 << 30)
            else:
                matrix = struct.pack(">9i", 1 << 16, 0, 0, 0, 1 << 16, 0, 0, 0, 1 << 30)
            tkhd_body = (
                b"\x00" + b"\x00\x00\x03"  # version 0 + flags
                + b"\x00" * 36
                + matrix
                + struct.pack(">II", width << 16, height << 16)
            )
            tkhd = struct.pack(">I4s", 8 + len(tkhd_body), b"tkhd") + tkhd_body
            trak = struct.pack(">I4s", 8 + len(tkhd), b"trak") + tkhd
            moov = struct.pack(">I4s", 8 + len(trak), b"moov") + trak
            ftyp = struct.pack(">I4s", 16, b"ftyp") + b"isom\x00\x00\x02\x00"
            return ftyp + moov

        with tempfile.TemporaryDirectory() as tmpdir:
            normal_path = os.path.join(tmpdir, "normal.mp4")
            rotated_path = os.path.join(tmpdir, "rotated.mp4")
            with open(normal_path, "wb") as fp:
                fp.write(make_mp4(1280, 720, rotate_90=False))
            with open(rotated_path, "wb") as fp:
                fp.write(make_mp4(1280, 720, rotate_90=True))

            with patch("main.shutil.which", return_value=None):
                self.assertEqual(main._probe_local_video_dimensions(normal_path), (1280, 720))
                self.assertEqual(main._probe_local_video_dimensions(rotated_path), (720, 1280))

        sample_path = os.path.join(os.path.dirname(os.path.dirname(__file__)), "assets", "input", "ai_ref_d76672db9bac.mp4")
        if os.path.isfile(sample_path):
            w, h = main._probe_local_video_dimensions(sample_path)
            self.assertEqual((w, h), (720, 1280))


if __name__ == "__main__":
    unittest.main()

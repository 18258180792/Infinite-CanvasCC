import asyncio
import base64
import json
import os
import sqlite3
import tempfile
import time
import unittest
from io import BytesIO
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import HTTPException
from PIL import Image, ImageDraw

import main
import storage_db


class _FakeAsyncHttpClient:
    def __init__(self, handler, *args, **kwargs):
        self._handler = handler

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def get(self, url, **kwargs):
        return await self._handler("GET", url, kwargs)

    async def post(self, url, **kwargs):
        return await self._handler("POST", url, kwargs)


class AuditFixes20261218Tests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = self._tmp.name
        self.data_dir = os.path.join(self.root, "data")
        self.canvas_dir = os.path.join(self.data_dir, "canvases")
        self.conv_dir = os.path.join(self.data_dir, "conversations")
        self.output_dir = os.path.join(self.root, "output")
        self.output_sub_dir = os.path.join(self.output_dir, "output")
        self.preview_dir = os.path.join(self.data_dir, "media_previews")
        self.workflow_dir = os.path.join(self.root, "workflows")
        self.assets_dir = os.path.join(self.root, "assets")
        self.asset_lib_dir = os.path.join(self.assets_dir, "library")
        for d in (
            self.data_dir,
            self.canvas_dir,
            self.conv_dir,
            self.output_dir,
            self.output_sub_dir,
            self.preview_dir,
            self.workflow_dir,
            self.assets_dir,
            self.asset_lib_dir,
        ):
            os.makedirs(d, exist_ok=True)
        self.history_file = os.path.join(self.data_dir, "history.json")
        self.asset_lib_path = os.path.join(self.data_dir, "asset_library.json")
        self.prompt_lib_path = os.path.join(self.data_dir, "prompt_libraries.json")
        self.clipboard_path = os.path.join(self.data_dir, "node_clipboard.json")
        self.projects_file = os.path.join(self.data_dir, "projects.json")
        self.db_path = os.path.join(self.data_dir, "studio.db")
        with open(self.history_file, "w", encoding="utf-8") as f:
            json.dump([], f)
        with open(self.asset_lib_path, "w", encoding="utf-8") as f:
            json.dump({"items": []}, f)
        with open(self.prompt_lib_path, "w", encoding="utf-8") as f:
            json.dump({"items": []}, f)
        with open(self.clipboard_path, "w", encoding="utf-8") as f:
            json.dump({}, f)
        with open(self.projects_file, "w", encoding="utf-8") as f:
            json.dump([], f)

        self._patches = [
            patch.object(main, "DATA_DIR", self.data_dir),
            patch.object(main, "CANVAS_DIR", self.canvas_dir),
            patch.object(main, "CONVERSATION_DIR", self.conv_dir),
            patch.object(main, "OUTPUT_DIR", self.output_dir),
            patch.object(main, "OUTPUT_OUTPUT_DIR", self.output_sub_dir),
            patch.object(main, "MEDIA_PREVIEW_DIR", self.preview_dir),
            patch.object(main, "WORKFLOW_DIR", self.workflow_dir),
            patch.object(main, "ASSETS_DIR", self.assets_dir),
            patch.object(main, "ASSET_LIBRARY_DIR", self.asset_lib_dir),
            patch.object(main, "HISTORY_FILE", self.history_file),
            patch.object(main, "ASSET_LIBRARY_PATH", self.asset_lib_path),
            patch.object(main, "PROMPT_LIBRARY_PATH", self.prompt_lib_path),
            patch.object(main, "NODE_CLIPBOARD_PATH", self.clipboard_path),
            patch.object(main, "PROJECTS_PATH", self.projects_file),
            patch.object(main, "_HISTORY_MEM_CACHE", {"path": "", "mtime_ns": None, "items": None}),
            patch.dict(main.CANVAS_TASKS, {}, clear=True),
            patch.dict(main.CHAT_TASKS, {}, clear=True),
            patch.dict(main._UPSTREAM_TASK_META, {}, clear=True),
        ]
        for p in self._patches:
            p.start()
        storage_db.ensure_schema(self.db_path)

    def tearDown(self):
        for p in reversed(self._patches):
            p.stop()
        self._tmp.cleanup()

    def _write_png(self, path: str, color=(220, 60, 40)):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        img = Image.new("RGB", (16, 16), color)
        img.save(path, format="PNG")
        return path

    # 1. storage_db WAL + prune_tasks + lookup_media_blob expected_dir
    def test_storage_db_wal_prune_tasks_and_lookup_expected_dir(self):
        with storage_db._connect(self.db_path) as conn:
            mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
            self.assertEqual(str(mode).lower(), "wal")
            now = time.time()
            # Cancelled stale task, old running task (>7d), recent running task, recent done task
            rows = [
                ("t-cancel", "image", "cancelled", "done", "", "", "image", "comfly", "m", "", "", "", 0, "", now - 3600, now - 3600, "{}"),
                ("t-old-run", "image", "running", "polling", "", "", "image", "comfly", "m", "", "", "", 0, "", now - 9 * 86400, now - 9 * 86400, "{}"),
                ("t-fresh-run", "image", "running", "polling", "", "", "image", "comfly", "m", "", "", "", 0, "", now - 100, now - 100, "{}"),
                ("t-recent-done", "image", "succeeded", "done", "", "", "image", "comfly", "m", "", "", "", 0, "", now - 60, now - 60, "{}"),
            ]
            for r in rows:
                conn.execute(
                    """
                    INSERT INTO canvas_tasks (
                        id, type, status, stage, upstream_task_id, submit_id, kind,
                        provider_id, model, prompt, canvas_id, error, status_code,
                        message, created_at, updated_at, task_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    r,
                )
            conn.commit()

        pruned = storage_db.prune_tasks(self.db_path, time.time() - 600, max_items=100)
        self.assertEqual(pruned, 2)
        with storage_db._connect(self.db_path) as conn:
            remaining = {r[0] for r in conn.execute("SELECT id FROM canvas_tasks").fetchall()}
        self.assertEqual(remaining, {"t-fresh-run", "t-recent-done"})

        inside_file = self._write_png(os.path.join(self.output_dir, "ok.png"))
        outside_file = self._write_png(os.path.join(self.root, "outside.png"))
        storage_db.record_media_blob(
            self.db_path, "h-in", "output", "/output/ok.png", inside_file, os.path.getsize(inside_file), 16, 16
        )
        storage_db.record_media_blob(
            self.db_path, "h-out", "output", "/output/outside.png", outside_file, os.path.getsize(outside_file), 16, 16
        )

        self.assertIsNotNone(storage_db.lookup_media_blob(self.db_path, "h-in", "output", expected_dir=self.output_dir))
        self.assertIsNone(storage_db.lookup_media_blob(self.db_path, "h-out", "output", expected_dir=self.output_dir))

    # 2. gc_storage_orphans protects conversations/history/clipboard/prompt_lib/active tasks + fails safe on corrupt asset_library
    async def test_gc_storage_orphans_protects_all_sources_and_corrupt_asset_lib(self):
        p_conv = self._write_png(os.path.join(self.output_sub_dir, "conv_ref.png"))
        p_hist = self._write_png(os.path.join(self.output_sub_dir, "hist_ref.png"))
        p_clip = self._write_png(os.path.join(self.output_sub_dir, "clip_ref.png"))
        p_plib = self._write_png(os.path.join(self.output_sub_dir, "plib_ref.png"))
        p_task = self._write_png(os.path.join(self.output_sub_dir, "task_ref.png"))
        p_orphan = self._write_png(os.path.join(self.output_sub_dir, "true_orphan.png"))

        with open(os.path.join(self.conv_dir, "c1.json"), "w", encoding="utf-8") as f:
            json.dump({"id": "c1", "messages": [{"images": ["/output/conv_ref.png"]}]}, f)
        with open(self.history_file, "w", encoding="utf-8") as f:
            json.dump([{"id": "h1", "images": ["/output/hist_ref.png"]}], f)
        with open(self.clipboard_path, "w", encoding="utf-8") as f:
            json.dump({"nodes": [{"imageUrl": "/output/clip_ref.png"}]}, f)
        with open(self.prompt_lib_path, "w", encoding="utf-8") as f:
            json.dump({"items": [{"url": "/output/plib_ref.png"}]}, f)
        main.CANVAS_TASKS["task-live"] = {"status": "running", "images": [{"url": "/output/task_ref.png"}]}

        res = await main.gc_storage_orphans(main.StorageGcOrphansRequest(dry_run=False))
        self.assertEqual(res["orphan_count"], 1)
        self.assertEqual(res["sample_files"], ["true_orphan.png"])
        for kept in (p_conv, p_hist, p_clip, p_plib, p_task):
            self.assertTrue(os.path.isfile(kept), f"expected protected file to survive: {kept}")
        self.assertFalse(os.path.isfile(p_orphan))

        # Corrupt asset_library.json must abort non-dry-run GC with 409
        with open(self.asset_lib_path, "w", encoding="utf-8") as f:
            f.write("{corrupt-json")
        dry = await main.gc_storage_orphans(main.StorageGcOrphansRequest(dry_run=True))
        self.assertTrue(dry["has_unreadable_canvas"])
        with self.assertRaises(HTTPException) as ctx:
            await main.gc_storage_orphans(main.StorageGcOrphansRequest(dry_run=False))
        self.assertEqual(ctx.exception.status_code, 409)

    # 3. remove_asset_library_file boundary guard
    def test_remove_asset_library_file_boundary_guard(self):
        outside = self._write_png(os.path.join(self.root, "secret.png"))
        inside = self._write_png(os.path.join(self.asset_lib_dir, "owned.png"))
        main.remove_asset_library_file({"file": "../secret.png", "url": "/assets/library/../secret.png"})
        self.assertTrue(os.path.isfile(outside))
        main.remove_asset_library_file({"file": "owned.png", "url": "/assets/library/owned.png"})
        self.assertFalse(os.path.isfile(inside))

    # 4. delete_history skips file still referenced elsewhere
    async def test_delete_history_protects_shared_media(self):
        shared_png = self._write_png(os.path.join(self.output_sub_dir, "shared.png"))
        only_hist_png = self._write_png(os.path.join(self.output_sub_dir, "only_hist.png"))
        with open(self.history_file, "w", encoding="utf-8") as f:
            json.dump(
                [
                    {"timestamp": 1234.5, "images": ["/output/shared.png", "/output/only_hist.png"]},
                ],
                f,
            )
        with open(os.path.join(self.canvas_dir, "canvas1.json"), "w", encoding="utf-8") as f:
            json.dump({"id": "canvas1", "nodes": [{"imageUrl": "/output/shared.png"}], "deleted_at": None}, f)

        res = await main.delete_history(main.DeleteHistoryRequest(timestamp=1234.5))
        self.assertTrue(res["success"])
        self.assertTrue(os.path.isfile(shared_png))
        self.assertFalse(os.path.isfile(only_hist_png))

    # 5. /api/generate workflow path traversal rejected
    async def test_generate_rejects_workflow_path_traversal(self):
        with patch.object(main, "collect_required_comfy_media", return_value=[]), \
             patch.object(main, "reserve_best_backend", return_value="127.0.0.1:8188"):
            for bad in ("../etc/passwd", "/tmp/evil.json", "not_json.txt", ""):
                req = main.GenerateRequest(workflow_json=bad, params={}, client_id="c1")
                res = await main.generate(req)
                self.assertEqual(res.get("images"), [], f"expected empty images for {bad}")
                self.assertIn("非法工作流路径", res.get("error", ""), f"failed for {bad}")

    # 6. compress_data_url_image handles animated GIF cleanly
    def test_compress_data_url_image_animated_gif(self):
        buf = BytesIO()
        f1 = Image.new("RGBA", (32, 32), (255, 0, 0, 255))
        f2 = Image.new("RGBA", (32, 32), (0, 255, 0, 255))
        d2 = ImageDraw.Draw(f2)
        d2.rectangle([4, 4, 20, 20], fill=(0, 0, 255, 128))
        f1.save(buf, format="GIF", save_all=True, append_images=[f2], duration=80, loop=0)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        out = main.compress_data_url_image(f"data:image/gif;base64,{b64}", max_size=24)
        self.assertTrue(out.startswith("data:image/"))
        raw = base64.b64decode(out.split(";base64,", 1)[1])
        with Image.open(BytesIO(raw)) as img:
            self.assertEqual(max(img.size), 24)

    # 7. Base-less PATCH tombstones protect deleted nodes
    async def test_patch_canvas_baseless_tombstone_protection(self):
        cid = "c_tombstone"
        initial = {
            "id": cid,
            "title": "Demo",
            "revision": 3,
            "updated_at": 1000,
            "nodes": [
                {"id": "n1", "type": "image", "imageUrl": "/output/a.png"},
                {"id": "n2", "type": "image", "imageUrl": "/output/b.png"},
            ],
            "connections": [{"id": "e1", "from": "n1", "to": "n2"}],
        }
        main.save_canvas(initial)
        base_ts = int((main.load_canvas(cid) or {}).get("updated_at") or 0)

        # Simulated patch deleting n1 first
        r1 = await main.patch_canvas(
            cid,
            main.CanvasPatchRequest(
                base_updated_at=base_ts,
                delete_node_ids=["n1"],
                deleted_node_ids={"n1": base_ts + 5},
                connections=[],
            ),
            compact=1,
        )
        self.assertTrue(r1["patched"])
        self.assertEqual([n["id"] for n in main.load_canvas(cid)["nodes"]], ["n2"])

        # Base-less PATCH (stale client omitting base_updated_at and still mentioning deleted n1) must not resurrect n1
        r2 = await main.patch_canvas(
            cid,
            main.CanvasPatchRequest(
                upsert_nodes=[{"id": "n1", "type": "image", "imageUrl": "/output/a.png"}, {"id": "n3", "type": "prompt"}],
            ),
            compact=1,
        )
        self.assertTrue(r2["patched"])
        final_ids = [n["id"] for n in main.load_canvas(cid)["nodes"]]
        self.assertNotIn("n1", final_ids)
        self.assertEqual(set(final_ids), {"n2", "n3"})

    # 8. query_video_task v2_generic, Fal COMPLETED without URL -> failed, VIDEO_URL_KEYS
    async def test_query_video_task_v2_generic_fal_missing_url_and_url_keys(self):
        self.assertNotIn("preview_url", main.VIDEO_URL_KEYS)
        self.assertNotIn("previewUrl", main.VIDEO_URL_KEYS)
        self.assertNotIn("last_frame_url", main.VIDEO_URL_KEYS)
        self.assertNotIn("lastFrameUrl", main.VIDEO_URL_KEYS)
        self.assertEqual(
            main.video_output_urls({"preview_url": "https://cdn.example/prev.mp4", "last_frame_url": "https://cdn.example/last.jpg"}),
            [],
        )

        provider = {"id": "soonstudio", "name": "SoonStudio", "base_url": "https://api.soonstudio.ai", "api_type": "soonstudio"}
        called_urls = []

        async def fake_poll(client, method, url, **kwargs):
            called_urls.append(url)
            req = httpx.Request(method, url)
            if "/fal/" in url and url.endswith("/status"):
                return httpx.Response(200, request=req, json={"status": "COMPLETED", "response_url": "https://api.soonstudio.ai/fal/kling/requests/fal-1"})
            if "/fal/" in url:
                return httpx.Response(200, request=req, json={"status": "COMPLETED", "logs": []})
            return httpx.Response(200, request=req, json={"status": "running"})

        with patch.object(main, "get_api_provider", return_value=provider), \
             patch.object(main, "provider_env_key_value", return_value="sk-test"), \
             patch.object(main, "_poll_with_live_client_and_fallback", side_effect=fake_poll):
            # Fal COMPLETED without video URL must return status=="failed"
            fal_res = await main.query_video_task(
                main.ImageTaskQueryRequest(provider_id="soonstudio", task_id="fal-1", model="fal-ai/kling-video/v2/master/text-to-video")
            )
            self.assertEqual(fal_res["status"], "failed")
            self.assertIn("未返回视频地址", fal_res["error"])

            # Unknown generic model should hit /v2/videos/generations/{id}, NOT runware even when model is custom-sora
            gen_res = await main.query_video_task(
                main.ImageTaskQueryRequest(provider_id="soonstudio", task_id="vid-gen-99", model="custom-sora-x")
            )
            self.assertEqual(gen_res["status"], "running")
            self.assertTrue(any("/v2/videos/generations/vid-gen-99" in u for u in called_urls))

    # 9. SoonStudio routes, Qwen prompt_extend, OpenRouter 1080p, MiniMax V2 res, Vidu frame order, regex tightening
    async def test_soonstudio_video_routes_and_payload_fixes(self):
        provider = {"id": "soonstudio", "name": "SoonStudio", "base_url": "https://api.soonstudio.ai", "api_type": "soonstudio"}
        # Regex tightening: generic models ending with -i2v/-t2v must NOT falsely route to qwen or fal
        self.assertFalse(main.is_soonstudio_fal_model("bytedance/seedance-1.5-pro", provider))
        self.assertFalse(main.is_soonstudio_fal_model("openrouter/model-x", provider))
        self.assertFalse(main.is_soonstudio_fal_model("seedream-v5-pro", provider))
        self.assertEqual(main.resolve_soonstudio_video_route(provider, "luma-ray-i2v"), "v2_generic")
        self.assertEqual(main.resolve_soonstudio_video_route(provider, "wan2.6-i2v"), "qwen")
        self.assertEqual(main.resolve_soonstudio_video_route(provider, "qwen3-video-t2v"), "qwen")

        # OpenRouter: seedance-2.5-flash caps 1080p->720p, whereas other OpenRouter models preserve 1080p
        with patch.object(main, "soonstudio_video_media_url", AsyncMock(return_value="https://cdn.example/f.png")):
            pl_flash = await main.build_soonstudio_openrouter_video_payload(
                main.CanvasVideoRequest(prompt="test", provider_id="soonstudio", model="bytedance/seedance-2.5-flash", resolution="1080p"),
                "bytedance/seedance-2.5-flash",
            )
            pl_pro = await main.build_soonstudio_openrouter_video_payload(
                main.CanvasVideoRequest(prompt="test", provider_id="soonstudio", model="google/veo-3-openrouter", resolution="1080p"),
                "google/veo-3-openrouter",
            )
        self.assertEqual(pl_flash["resolution"], "720p")
        self.assertEqual(pl_pro["resolution"], "1080p")

        # Qwen prompt_extend respects False, MiniMax V2 defaults 768P and maps 480P, Vidu honors reversed last_frame/first_frame roles
        seen_bodies = []

        async def mock_post(client, url, **kwargs):
            seen_bodies.append((url, kwargs.get("json")))
            return httpx.Response(200, json={"output": {"task_id": "t1"}, "task_id": "t1"})

        with patch.object(main, "provider_env_key_value", return_value="sk-test"), \
             patch.object(main, "post_with_safe_proxy_fallback", side_effect=mock_post), \
             patch.object(main, "_soonstudio_poll_json_loop", AsyncMock(return_value=(["https://cdn.example/out.mp4"], {"ok": True}))), \
             patch.object(main, "report_canvas_task_progress", AsyncMock()), \
             patch.object(main, "_soonstudio_download_video_urls", AsyncMock(return_value=["/output/out.mp4"])), \
             patch.object(main, "_soonstudio_collect_video_media", AsyncMock(return_value=([("https://cdn.example/last.png", "last_frame"), ("https://cdn.example/first.png", "first_frame")], [], []))):
            await main.generate_soonstudio_qwen_video(
                main.CanvasVideoRequest(prompt="qwen test", enhance_prompt=False, resolution="720p"),
                provider,
                "wan2.6-i2v",
            )
            await main.generate_soonstudio_minimax_v2_video(
                main.CanvasVideoRequest(prompt="mm test", resolution="480p"),
                provider,
                "minimax-h2",
            )
            await main.generate_soonstudio_minimax_v2_video(
                main.CanvasVideoRequest(prompt="mm default", resolution=""),
                provider,
                "minimax-h2",
            )
            await main.generate_soonstudio_vidu_video(
                main.CanvasVideoRequest(prompt="vidu kf", resolution="540p"),
                provider,
                "viduq3-pro",
            )

        qwen_body = seen_bodies[0][1]
        self.assertIs(qwen_body["parameters"]["prompt_extend"], False)
        mm_480_body = seen_bodies[1][1]
        mm_def_body = seen_bodies[2][1]
        self.assertEqual(mm_480_body["resolution"], "480P")
        self.assertEqual(mm_def_body["resolution"], "768P")
        vidu_body = seen_bodies[3][1]
        self.assertEqual(vidu_body["resolution"], "540p")
        self.assertEqual(vidu_body["images"], ["https://cdn.example/first.png", "https://cdn.example/last.png"])

    # 10. Midjourney & Fal do not double-download when generating output
    async def test_soonstudio_mj_and_fal_no_double_download(self):
        provider = {"id": "soonstudio", "name": "SoonStudio", "base_url": "https://api.soonstudio.ai", "api_type": "soonstudio"}

        # Midjourney: clean_raw replaces upstream imageUrl with already-downloaded local URLs
        with patch.object(main, "provider_env_key_value", return_value="sk-test"), \
             patch.object(main, "soonstudio_midjourney_post", AsyncMock(return_value={"task_id": "mj-1"})), \
             patch.object(main, "soonstudio_midjourney_fetch_result", AsyncMock(return_value={
                 "status": "succeeded",
                 "images": ["/output/mj_1.png"],
                 "task_id": "mj-1",
                 "raw": {"id": "mj-1", "imageUrl": "https://cdn.mj/res.png"},
             })), \
             patch.object(main.asyncio, "sleep", AsyncMock()), \
             patch.object(main, "report_canvas_task_progress", AsyncMock()):
            mj_item, mj_raw = await main.generate_soonstudio_midjourney_image("cat", "1024x1024", provider=provider)
        self.assertEqual(mj_item, {"type": "url", "value": "/output/mj_1.png"})
        self.assertEqual(mj_raw["id"], "mj-1")
        self.assertEqual(mj_raw["data"], [{"url": "/output/mj_1.png"}])
        self.assertNotIn("https://cdn.mj/res.png", json.dumps(mj_raw))

        # Fal: downloads via save_ai_image_to_output once and clean_raw points to local URL
        save_calls = []

        async def mock_save_img(item, prefix="online_", **kw):
            save_calls.append(item)
            return "/output/soon_fal_1.png"

        with patch.object(main, "provider_env_key_value", return_value="sk-test"), \
             patch.object(main, "post_with_safe_proxy_fallback", AsyncMock(return_value=httpx.Response(200, json={
                 "images": [{"url": "https://cdn.fal/res.png", "content_type": "image/png"}],
                 "seed": 42,
             }))), \
             patch.object(main, "save_ai_image_to_output", side_effect=mock_save_img), \
             patch.object(main, "report_canvas_task_progress", AsyncMock()):
            fal_item, fal_raw = await main.generate_soonstudio_fal_image(
                "dog", "1024x1024", "fal-ai/flux/dev", provider=provider
            )
        self.assertEqual(len(save_calls), 1)
        self.assertEqual(fal_item, {"type": "url", "value": "/output/soon_fal_1.png"})
        self.assertEqual(fal_raw["images"], [{"url": "/output/soon_fal_1.png"}])
        self.assertEqual(fal_raw["seed"], 42)
        self.assertNotIn("https://cdn.fal/res.png", json.dumps(fal_raw))

    # 11. /images/edits preserves 402 and refuses fallback on ReadTimeout
    async def test_images_edits_preserves_402_and_blocks_readtimeout_fallback(self):
        provider = {
            "id": "custom_openai",
            "name": "CustomOpenAI",
            "base_url": "https://api.example.test",
            "api_type": "openai",
            "image_endpoint": "/v1/images/generations",
            "image_edit_endpoint": "/v1/images/edits",
        }
        self._write_png(os.path.join(self.output_sub_dir, "ref.png"))
        gen_called = {"count": 0}

        async def handle_http(method, url, kwargs):
            if url.endswith("/images/edits"):
                return httpx.Response(402, text="Insufficient credits")
            gen_called["count"] += 1
            return httpx.Response(200, json={"data": []})

        with patch.object(main, "get_api_provider", return_value=provider), \
             patch.object(main, "provider_env_key_value", return_value="sk-test"), \
             patch.object(main, "shared_async_http_client", side_effect=lambda *a, **kw: _FakeAsyncHttpClient(handle_http)):
            with self.assertRaises(HTTPException) as ctx_402:
                await main.generate_ai_image(
                    "edit",
                    "1024x1024",
                    "high",
                    "seedream-v5-pro",
                    reference_images=[{"url": "/output/ref.png", "role": "image_1"}],
                    provider_id="custom_openai",
                )
        self.assertEqual(ctx_402.exception.status_code, 402)
        self.assertEqual(gen_called["count"], 0)

        async def handle_read_timeout(method, url, kwargs):
            if url.endswith("/images/edits"):
                raise httpx.ReadTimeout("timed out after POST")
            gen_called["count"] += 1
            return httpx.Response(200, json={"data": []})

        with patch.object(main, "get_api_provider", return_value=provider), \
             patch.object(main, "provider_env_key_value", return_value="sk-test"), \
             patch.object(main, "shared_async_http_client", side_effect=lambda *a, **kw: _FakeAsyncHttpClient(handle_read_timeout)):
            with self.assertRaises(HTTPException) as ctx_rt:
                await main.generate_ai_image(
                    "edit",
                    "1024x1024",
                    "high",
                    "seedream-v5-pro",
                    reference_images=[{"url": "/output/ref.png", "role": "image_1"}],
                    provider_id="custom_openai",
                )
        self.assertEqual(ctx_rt.exception.status_code, 502)
        self.assertIn("无法确认", ctx_rt.exception.detail)
        self.assertEqual(gen_called["count"], 0)

    # 12. post_openai_responses never falls back after ReadTimeout
    async def test_post_openai_responses_no_fallback_on_read_timeout(self):
        calls = []

        class _Client:
            async def post(self, url, headers=None, json=None):
                calls.append(url)
                raise httpx.ReadTimeout("upstream slow after request sent")

        stream_fallback = AsyncMock(
            return_value=httpx.Response(
                200,
                request=httpx.Request("POST", "https://api.example.test/v1/responses"),
                json={"fallback": "stream"},
            )
        )
        with patch.object(main, "post_openai_responses_stream", stream_fallback):
            resp_rt = await main.post_openai_responses(
                _Client(),
                "https://api.example.test/v1/responses",
                {"Authorization": "Bearer sk-test"},
                {"model": "gpt-5.4", "input": "hi"},
            )
            self.assertEqual(resp_rt.status_code, 502)
            self.assertIn("已停止自动重试", resp_rt.text)
            self.assertEqual(calls, ["https://api.example.test/v1/responses"])
            self.assertEqual(stream_fallback.await_count, 0)

            # ConnectError (pre-send failure) SHOULD allow fallback to stream
            calls2 = []

            class _ConnectFailClient:
                async def post(self, url, headers=None, json=None):
                    calls2.append(url)
                    raise httpx.ConnectError("dns fail")

            resp = await main.post_openai_responses(
                _ConnectFailClient(),
                "https://api.example.test/v1/responses",
                {"Authorization": "Bearer sk-test"},
                {"model": "gpt-5.4", "input": "hi"},
            )
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(stream_fallback.await_count, 1)
            self.assertEqual(calls2, ["https://api.example.test/v1/responses"])


if __name__ == "__main__":
    unittest.main()

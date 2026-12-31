import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import HTTPException
from starlette.datastructures import UploadFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main
import storage_db


class _FakeStreamResponse:
    def __init__(self, status_code=200, headers=None, lines=None, json_body=None, text_body=""):
        self.status_code = status_code
        self.headers = headers or {"content-type": "text/event-stream"}
        self._lines = lines or []
        self._json_body = json_body
        self._text_body = text_body

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def aread(self):
        if self._json_body is not None:
            return json.dumps(self._json_body).encode("utf-8")
        return self._text_body.encode("utf-8")

    async def aiter_lines(self):
        for line in self._lines:
            yield line


class _FakeAsyncClient:
    def __init__(self, responder):
        self.responder = responder
        self.requests = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    def stream(self, method, url, headers=None, json=None):
        self.requests.append({"method": method, "url": url, "json": json})
        return self.responder("stream", url, json)

    async def post(self, url, headers=None, json=None):
        self.requests.append({"method": "POST", "url": url, "json": json})
        return self.responder("post", url, json)


class StorageEngineAndAgentV2Tests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.data_dir = self.root / "data"
        self.canvases_dir = self.data_dir / "canvases"
        self.assets_dir = self.root / "assets"
        self.inputs_dir = self.assets_dir / "input"
        self.outputs_dir = self.assets_dir / "output"
        self.previews_dir = self.data_dir / "media_previews"
        self.legacy_output_dir = self.root / "output"
        for p in (self.data_dir, self.canvases_dir, self.inputs_dir, self.outputs_dir, self.previews_dir, self.legacy_output_dir):
            p.mkdir(parents=True, exist_ok=True)
        self.history_file = self.root / "history.json"
        self.history_file.write_text("[]", encoding="utf-8")
        self.projects_file = self.data_dir / "projects.json"
        self.projects_file.write_text('{"projects":[]}', encoding="utf-8")
        self.asset_lib_file = self.data_dir / "asset_library.json"
        self.asset_lib_file.write_text('{"categories":[]}', encoding="utf-8")

        self.stack.enter_context(patch.object(main, "DATA_DIR", str(self.data_dir)))
        self.stack.enter_context(patch.object(main, "CANVAS_DIR", str(self.canvases_dir)))
        self.stack.enter_context(patch.object(main, "ASSETS_DIR", str(self.assets_dir)))
        self.stack.enter_context(patch.object(main, "OUTPUT_INPUT_DIR", str(self.inputs_dir)))
        self.stack.enter_context(patch.object(main, "OUTPUT_OUTPUT_DIR", str(self.outputs_dir)))
        self.stack.enter_context(patch.object(main, "OUTPUT_DIR", str(self.legacy_output_dir)))
        self.stack.enter_context(patch.object(main, "MEDIA_PREVIEW_DIR", str(self.previews_dir)))
        self.stack.enter_context(patch.object(main, "HISTORY_FILE", str(self.history_file)))
        self.stack.enter_context(patch.object(main, "PROJECTS_PATH", str(self.projects_file)))
        self.stack.enter_context(patch.object(main, "ASSET_LIBRARY_PATH", str(self.asset_lib_file)))

    def test_sqlite_canvas_meta_index_and_disk_slimming(self):
        cv = main.new_canvas(title="测试画布", kind="smart")
        cid = cv["id"]
        cv["nodes"] = [{
            "id": "n1",
            "type": "smart-image",
            "x": 100,
            "y": 200,
            "runPrompt": "高清产品主图",
            "runModelPrompt": "高清产品主图",
            "promptDraftText": "高清产品主图",
            "promptDraftHtml": "高清产品主图",
        }]
        main.save_canvas(cv)

        raw_on_disk = json.loads((self.canvases_dir / f"{cid}.json").read_text(encoding="utf-8"))
        self.assertNotIn("runModelPrompt", raw_on_disk["nodes"][0])
        self.assertNotIn("promptDraftHtml", raw_on_disk["nodes"][0])

        loaded = main.load_canvas(cid)
        self.assertEqual(loaded["nodes"][0]["runModelPrompt"], "高清产品主图")
        self.assertEqual(loaded["nodes"][0]["promptDraftHtml"], "高清产品主图")

        records = main.iter_canvas_records(include_deleted=False)
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["node_count"], 1)

        # Second call uses SQLite mtime/size cache without re-reading JSON files
        with patch.object(main, "_parse_canvas_record_file", side_effect=AssertionError("should use SQLite cache")):
            cached_records = main.iter_canvas_records(include_deleted=False)
        self.assertEqual(len(cached_records), 1)

    async def test_patch_canvas_incremental_upsert_delete_reorder_and_conflict(self):
        cv = main.new_canvas(title="增量测试", kind="smart")
        cid = cv["id"]
        cv["nodes"] = [
            {"id": "n1", "type": "smart-image", "x": 10, "y": 20},
            {"id": "n2", "type": "smart-image", "x": 100, "y": 20},
        ]
        main.save_canvas(cv)
        base_ts = main.load_canvas(cid)["updated_at"]

        res = await main.patch_canvas(
            cid,
            main.CanvasPatchRequest(
                base_updated_at=base_ts,
                upsert_nodes=[
                    {"id": "n1", "type": "smart-image", "x": 55, "y": 66},
                    {"id": "n3", "type": "smart-prompt", "x": 300, "y": 40, "text": "hello"},
                ],
                delete_node_ids=["n2"],
                node_order=["n3", "n1"],
                connections=[{"from": "n3", "to": "n1", "kind": "flow"}],
            ),
            compact=1,
        )
        self.assertTrue(res["patched"])
        new_ts = res["canvas"]["updated_at"]
        self.assertGreater(new_ts, base_ts)

        after = main.load_canvas(cid)
        self.assertEqual([n["id"] for n in after["nodes"]], ["n3", "n1"])
        self.assertEqual(after["nodes"][1]["x"], 55)
        self.assertEqual(after["connections"], [{"from": "n3", "to": "n1", "kind": "flow"}])

        # Stale base_updated_at triggers HTTP 409
        with self.assertRaises(HTTPException) as caught:
            await main.patch_canvas(
                cid,
                main.CanvasPatchRequest(base_updated_at=base_ts, upsert_nodes=[{"id": "n1", "x": 999}]),
            )
        self.assertEqual(caught.exception.status_code, 409)

    async def test_canvas_tasks_persist_and_recover_across_restart(self):
        task_id = "canvas_img_restart_test"
        entry = {
            "id": task_id,
            "type": "online-image",
            "status": "running",
            "stage": "polling",
            "upstream_task_id": "upstream-xyz-999",
            "provider_id": "soonstudio",
            "model": "seedream-v5-pro",
            "canvas_id": "cv_1",
            "created_at": 1700000000.0,
            "updated_at": 1700000000.0,
        }
        storage_db.upsert_task(main._studio_db_path(), entry)

        # Simulate cold memory after server restart
        with main.CANVAS_TASK_LOCK:
            main.CANVAS_TASKS.pop(task_id, None)

        fetched = await main.get_canvas_image_task(task_id)
        self.assertEqual(fetched["upstream_task_id"], "upstream-xyz-999")
        self.assertEqual(fetched["provider_id"], "soonstudio")
        self.assertEqual(fetched["status"], "running")
        # Non-terminal DB snapshot from another process must not be frozen in CANVAS_TASKS
        self.assertNotIn(task_id, main.CANVAS_TASKS)

        storage_db.upsert_task(
            main._studio_db_path(),
            {**entry, "status": "failed", "error": "generate failed", "updated_at": main.time.time() + 10},
        )
        refetched = await main.get_canvas_image_task(task_id)
        self.assertEqual(refetched["status"], "failed")
        self.assertEqual(refetched["error"], "generate failed")
        self.assertEqual(main.CANVAS_TASKS[task_id]["status"], "failed")

        # Also verify restore_canvas_tasks_from_db transitions stale running task safely
        entry_recent = dict(entry, id="canvas_img_recent", updated_at=main.time.time())
        storage_db.upsert_task(main._studio_db_path(), entry_recent)
        with main.CANVAS_TASK_LOCK:
            main.CANVAS_TASKS.clear()
        restored_count = main.restore_canvas_tasks_from_db()
        self.assertGreaterEqual(restored_count, 1)
        self.assertEqual(main.CANVAS_TASKS["canvas_img_recent"]["status"], "failed")
        self.assertEqual(main.CANVAS_TASKS["canvas_img_recent"]["upstream_task_id"], "upstream-xyz-999")

    async def test_sha256_upload_dedup_and_gc_orphans(self):
        payload_bytes = b"\x89PNG\r\n\x1a\nfake-png-content-12345"
        f1 = UploadFile(filename="a.png", file=io.BytesIO(payload_bytes))
        f2 = UploadFile(filename="b.png", file=io.BytesIO(payload_bytes))

        r1 = await main.upload_ai_reference([f1])
        r2 = await main.upload_ai_reference([f2])
        self.assertEqual(r1["files"][0]["url"], r2["files"][0]["url"])
        self.assertTrue(r2["files"][0].get("deduplicated"))

        # Orphan GC test
        keep_path = self.outputs_dir / "keep.png"
        keep_path.write_bytes(b"keep")
        orphan_path = self.outputs_dir / "orphan.png"
        orphan_path.write_bytes(b"orphan-bytes")

        cv = main.new_canvas(title="GC测试", kind="smart")
        cv["nodes"] = [{"id": "n1", "images": [{"url": "/assets/output/keep.png"}]}]
        main.save_canvas(cv)

        dry = await main.gc_storage_orphans(main.StorageGcOrphansRequest(dry_run=True))
        self.assertEqual(dry["orphan_count"], 1)
        self.assertIn("orphan.png", dry["sample_files"])
        self.assertTrue(orphan_path.exists())

        real = await main.gc_storage_orphans(main.StorageGcOrphansRequest(dry_run=False))
        self.assertEqual(real["orphan_count"], 1)
        self.assertTrue(keep_path.exists())
        self.assertFalse(orphan_path.exists())

    async def test_agent_native_tool_calling_and_400_fallback(self):
        provider = {
            "id": "test-oa",
            "name": "TestOA",
            "protocol": "openai",
            "base_url": "https://agent.example.test/v1",
            "chat_models": ["gpt-5.5"],
        }
        payload = main.SmartCanvasAgentRequest(
            canvas_id="cv_agent",
            message="先建提示词节点再生成，并整理画布",
            provider="test-oa",
            model="gpt-5.5",
            enable_native_tools=True,
            canvas_nodes=[main.SmartCanvasAgentNodeInput(id="n1", index=1, title="产品原图", selected=True)],
        )

        # Case 1: Native tool_calls streamed in chunks
        tool_args = json.dumps({
            "action": "create_generation_node",
            "reply": "已规划多步生图并整理画布",
            "prompt_nodes": [{"step_id": "p1", "title": "分镜脚本", "text": "商业摄影光影", "source_node_ids": ["n1"]}],
            "tasks": [{"step_id": "g1", "title": "海报成图", "source_node_ids": ["n1", "p1"], "prompt": "以图片 1 为主体", "aspect_ratio": "3:4"}],
            "organize": {"arrange": True, "renames": [{"node_id": "n1", "title": "主产品图"}]},
        }, ensure_ascii=False)
        mid = len(tool_args) // 2
        sse_tool_lines = [
            f'data: {json.dumps({"choices":[{"delta":{"content":"好的，我来为您安排。"}}]})}',
            f'data: {json.dumps({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"plan_canvas_operations","arguments":tool_args[:mid]}}]}}]})}',
            f'data: {json.dumps({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":tool_args[mid:]}}]}}]})}',
            "data: [DONE]",
        ]

        client1 = _FakeAsyncClient(lambda kind, url, body: _FakeStreamResponse(200, lines=sse_tool_lines))
        with patch.object(main, "resolve_chat_provider", return_value=("https://agent.example.test/v1", {}, "gpt-5.5")), \
             patch.object(main, "get_api_provider", return_value=provider), \
             patch.object(main, "shared_async_http_client", return_value=client1):
            events = [ev async for ev in main.iter_smart_canvas_agent_reply(payload)]

        self.assertTrue("tools" in client1.requests[0]["json"])
        done_ev = [e for e in events if e["type"] == "done"][0]
        plan = done_ev["plan"]
        self.assertEqual(plan["action"], "create_generation_node")
        self.assertEqual(plan["prompt_nodes"][0]["step_id"], "p1")
        self.assertEqual(plan["tasks"][0]["source_node_ids"], ["n1", "p1"])
        self.assertTrue(plan["organize"]["arrange"])

        # Case 2: Relay returns 400 on `tools`, transparently falls back without `tools`
        call_counter = {"n": 0}

        def responder_fallback(kind, url, body):
            call_counter["n"] += 1
            if call_counter["n"] == 1:
                return _FakeStreamResponse(400, text_body="tools not supported")
            return _FakeStreamResponse(
                200,
                lines=[
                    'data: {"choices":[{"delta":{"content":"已整理画布<agent_plan>{\\"action\\":\\"organize_canvas\\",\\"reply\\":\\"已整理\\",\\"organize\\":{\\"arrange\\":true}}</agent_plan>"}}]}',
                    "data: [DONE]",
                ],
            )

        client2 = _FakeAsyncClient(responder_fallback)
        with patch.object(main, "resolve_chat_provider", return_value=("https://agent.example.test/v1", {}, "gpt-5.5")), \
             patch.object(main, "get_api_provider", return_value=provider), \
             patch.object(main, "shared_async_http_client", return_value=client2):
            events2 = [ev async for ev in main.iter_smart_canvas_agent_reply(payload)]

        self.assertEqual(len(client2.requests), 2)
        self.assertIn("tools", client2.requests[0]["json"])
        self.assertNotIn("tools", client2.requests[1]["json"])
        done_ev2 = [e for e in events2 if e["type"] == "done"][0]
        self.assertEqual(done_ev2["plan"]["action"], "organize_canvas")
        self.assertTrue(done_ev2["plan"]["organize"]["arrange"])

        # Case 3: Relay returns HTTP 200 empty stream on `tools`, transparently retries without `tools`
        call_counter_empty = {"n": 0}

        def responder_empty_200(kind, url, body):
            call_counter_empty["n"] += 1
            if call_counter_empty["n"] == 1:
                return _FakeStreamResponse(
                    200,
                    lines=[
                        'data: {"choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":"stop"}]}',
                        "data: [DONE]",
                    ],
                )
            return _FakeStreamResponse(
                200,
                lines=[
                    'data: {"choices":[{"delta":{"content":"你好！我可以帮你改图。"}}]}',
                    "data: [DONE]",
                ],
            )

        client3 = _FakeAsyncClient(responder_empty_200)
        with patch.object(main, "resolve_chat_provider", return_value=("https://agent.example.test/v1", {}, "gpt-5.5")), \
             patch.object(main, "get_api_provider", return_value=provider), \
             patch.object(main, "shared_async_http_client", return_value=client3):
            events3 = [ev async for ev in main.iter_smart_canvas_agent_reply(payload)]

        self.assertEqual(len(client3.requests), 2)
        self.assertIn("tools", client3.requests[0]["json"])
        self.assertNotIn("tools", client3.requests[1]["json"])
        done_ev3 = [e for e in events3 if e["type"] == "done"][0]
        self.assertEqual(done_ev3["text"], "你好！我可以帮你改图。")

        # Case 4: Grsai provider skips native `tools` up front even when enable_native_tools=True
        grsai_provider = {
            "id": "grsai",
            "name": "Grsai API",
            "protocol": "openai",
            "image_request_mode": "grsai",
            "base_url": "https://grsai.dakka.com.cn",
            "chat_models": ["gemini-3.8-flash"],
        }
        grsai_payload = main.SmartCanvasAgentRequest(
            canvas_id="cv_grsai",
            message="hi",
            provider="grsai",
            model="gemini-3.8-flash",
            enable_native_tools=True,
        )
        client4 = _FakeAsyncClient(
            lambda kind, url, body: _FakeStreamResponse(
                200,
                lines=[
                    'data: {"choices":[{"delta":{"content":"你好！有什么可以帮你？"}}]}',
                    "data: [DONE]",
                ],
            )
        )
        with patch.object(main, "resolve_chat_provider", return_value=("https://grsai.dakka.com.cn/v1", {}, "gemini-3.8-flash")), \
             patch.object(main, "get_api_provider", return_value=grsai_provider), \
             patch.object(main, "shared_async_http_client", return_value=client4):
            events4 = [ev async for ev in main.iter_smart_canvas_agent_reply(grsai_payload)]

        self.assertEqual(len(client4.requests), 1)
        self.assertNotIn("tools", client4.requests[0]["json"])
        done_ev4 = [e for e in events4 if e["type"] == "done"][0]
        self.assertEqual(done_ev4["text"], "你好！有什么可以帮你？")

    async def test_agent_thread_persistence_and_critique_endpoint(self):
        saved = await main.save_smart_canvas_agent_threads(
            "cv_threads",
            main.SmartCanvasAgentThreadsPayload(
                active_thread_id="t1",
                threads=[{"id": "t1", "title": "测试线程", "messages": [{"role": "user", "content": "hi"}]}],
            ),
        )
        self.assertEqual(saved["active_thread_id"], "t1")
        loaded = await main.get_smart_canvas_agent_threads("cv_threads")
        self.assertEqual(len(loaded["threads"]), 1)
        self.assertEqual(loaded["threads"][0]["title"], "测试线程")

        # Critique endpoint test
        critique_json = {
            "score": 68,
            "passed": False,
            "summary": "顶部包装文字略糊",
            "issues": ["文字不够锐利"],
            "refined_prompt": "保持 图片 1 构图，确保顶部品牌文字清晰锐利",
            "aspect_ratio": "3:4",
        }
        client = _FakeAsyncClient(
            lambda kind, url, body: httpx.Response(
                200,
                json={"choices": [{"message": {"content": json.dumps(critique_json, ensure_ascii=False)}}]},
            )
        )
        with patch.object(main, "resolve_chat_provider", return_value=("https://agent.example.test/v1", {}, "gpt-5.5")), \
             patch.object(main, "get_api_provider", return_value={"id": "test", "protocol": "openai"}), \
             patch.object(main, "vision_image_urls_for_reference", return_value=["data:image/png;base64,AAAA"]), \
             patch.object(main, "shared_async_http_client", return_value=client):
            crit = await main.critique_smart_canvas_generation(
                main.SmartCanvasCritiqueRequest(
                    canvas_id="cv_threads",
                    node_id="n_gen",
                    target_image_url="/assets/output/gen.png",
                    reference_image_urls=["/assets/input/ref.png"],
                    prompt="原提示词",
                )
            )
        self.assertEqual(crit["score"], 68)
        self.assertFalse(crit["passed"])
        self.assertEqual(crit["aspect_ratio"], "3:4")
        self.assertIn("图片 1", crit["refined_prompt"])

    async def test_media_preview_etag_304_and_prewarm_endpoint(self):
        from PIL import Image
        from starlette.requests import Request

        img_path = Path(main.OUTPUT_OUTPUT_DIR) / "prewarm_sample.jpg"
        Image.new("RGB", (600, 400), color=(40, 120, 200)).save(img_path, format="JPEG")
        preview_dir = self.data_dir / "previews"

        canvas = main.new_canvas(title="预热画布", kind="smart")
        canvas["nodes"] = [
            {
                "id": "n1",
                "type": "smart-image",
                "x": 0,
                "y": 0,
                "images": [{"url": "/assets/output/prewarm_sample.jpg", "kind": "image"}],
            }
        ]
        main.save_canvas(canvas)

        with patch.object(main, "MEDIA_PREVIEW_DIR", str(preview_dir)):
            # 1. Prewarm builds missing WebP cache synchronously when sync=1
            warm = await main.prewarm_canvas_previews(canvas["id"], w=512, sync=1)
            self.assertEqual(warm["queued"], 1)
            self.assertEqual(warm["generated"], 1)
            self.assertEqual(warm["already_cached"], 0)

            # Second call reports already_cached=1
            warm2 = await main.prewarm_canvas_previews(canvas["id"], w=512, sync=1)
            self.assertEqual(warm2["queued"], 0)
            self.assertEqual(warm2["already_cached"], 1)

            # 2. /api/media-preview returns ETag & Cache-Control, and 304 when If-None-Match matches
            req1 = Request({"type": "http", "headers": []})
            resp1 = await main.media_preview(url="/assets/output/prewarm_sample.jpg", w=512, request=req1)
            etag = resp1.headers.get("etag")
            cache_ctrl = resp1.headers.get("cache-control", "")
            self.assertTrue(etag)
            self.assertIn("max-age=31536000", cache_ctrl)
            self.assertIn("immutable", cache_ctrl)

            req304 = Request({"type": "http", "headers": [(b"if-none-match", etag.encode("latin-1"))]})
            resp304 = await main.media_preview(url="/assets/output/prewarm_sample.jpg", w=512, request=req304)
            self.assertEqual(resp304.status_code, 304)

    async def test_agent_full_canvas_map_and_thread_focus_resolution(self):
        from PIL import Image
        (Path(main.OUTPUT_OUTPUT_DIR) / "focus.png").write_bytes(b"")
        Image.new("RGB", (64, 64), color=(120, 180, 220)).save(Path(main.OUTPUT_OUTPUT_DIR) / "focus.png", format="PNG")
        all_ids = [f"n_{i}" for i in range(1, 211)]
        payload = main.SmartCanvasAgentRequest(
            canvas_id="cv_map",
            message="把第150和第151号猫砂定稿节点分组并选中，基于第150张把背景再调暗一点",
            canvas_map="【全画布全局语义索引（共 210 个节点）】\n- 泳道1「绿茶猫砂」：#150 id=n_150[R2·生成图⭐]\"猫砂定稿A\" | #151 id=n_151[R2·生成图⭐]\"猫砂定稿B\"",
            all_node_ids=all_ids,
            canvas_nodes=[
                main.SmartCanvasAgentNodeInput(
                    id="n_1",
                    index=1,
                    title="最近焦点图",
                    is_thread_focus=True,
                    image_urls=["/assets/output/focus.png"],
                ),
            ],
        )
        with patch.object(main, "vision_image_urls_for_reference", return_value=["data:image/png;base64,FOCUS"]):
            content_parts, plain_text = await main.build_smart_canvas_agent_user_message(payload)

        self.assertIn("【全画布全局语义索引", plain_text)
        self.assertIn("本对话上一轮焦点节点", plain_text)
        self.assertIsInstance(content_parts, list)
        self.assertTrue(any(p.get("type") == "image_url" for p in content_parts))

        plan_raw = json.dumps({
            "action": "create_generation_node",
            "reply": "已定位定稿节点，并将串联两步暗背景微调与分组",
            "tasks": [
                {
                    "step_id": "step_1",
                    "title": "暗背景微调初稿",
                    "source_node_ids": ["#150", "图1"],
                    "prompt": "保持 图片 1 主体，加深背景光影",
                },
                {
                    "step_id": "step_2",
                    "title": "精修成图",
                    "source_node_ids": ["step_1", "n_150#0"],
                    "prompt": "以 图片 1 为基础，对照 图片 2 还原文字细节",
                },
            ],
            "organize": {
                "groups": [
                    {"title": "猫砂定稿组", "node_ids": ["n_150", "#151"]},
                ],
                "renames": [{"node_id": "n_150", "title": "绿茶猫砂_定稿A"}],
                "stars": [{"node_id": "n_151", "starred": True}],
                "select_node_ids": ["n_150", "n_151"],
                "focus_node_id": "n_150",
            },
        }, ensure_ascii=False)
        _, normalized = main.parse_smart_canvas_agent_plan(f"方案如下<agent_plan>{plan_raw}</agent_plan>", payload)
        self.assertEqual(normalized["action"], "create_generation_node")
        self.assertEqual(normalized["tasks"][0]["source_node_ids"], ["n_150", "n_1"])
        self.assertEqual(normalized["tasks"][1]["source_node_ids"], ["step_1", "n_150#0"])
        self.assertEqual(normalized["organize"]["groups"][0]["node_ids"], ["n_150", "n_151"])
        self.assertEqual(normalized["organize"]["renames"], [{"node_id": "n_150", "title": "绿茶猫砂_定稿A"}])
        self.assertEqual(normalized["organize"]["stars"], [{"node_id": "n_151", "starred": True}])
        self.assertEqual(normalized["organize"]["select_node_ids"], ["n_150", "n_151"])
        self.assertEqual(normalized["organize"]["focus_node_id"], "n_150")


if __name__ == "__main__":
    unittest.main()

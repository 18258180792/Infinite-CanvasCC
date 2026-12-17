import asyncio
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


class _MockResponse:
    def __init__(self, status_code=200, json_data=None, text=None, headers=None, lines=None, content=b""):
        self.status_code = status_code
        self._json_data = json_data
        if text is not None:
            self.text = text
        elif json_data is not None:
            self.text = json.dumps(json_data, ensure_ascii=False)
        else:
            self.text = ""
        self.content = content or self.text.encode("utf-8")
        self.headers = headers or {"content-type": "application/json"}
        self._lines = lines or []

    def json(self):
        if self._json_data is not None:
            return self._json_data
        return json.loads(self.text or "{}")

    def raise_for_status(self):
        if self.status_code >= 400:
            import httpx
            req = httpx.Request("POST", "https://api.soonstudio.ai")
            resp = httpx.Response(self.status_code, text=self.text, request=req)
            raise httpx.HTTPStatusError(f"HTTP {self.status_code}", request=req, response=resp)

    async def aread(self):
        return self.content

    async def aiter_lines(self):
        for line in self._lines:
            yield line


class _MockStreamCtx:
    def __init__(self, response):
        self._response = response

    async def __aenter__(self):
        return self._response

    async def __aexit__(self, exc_type, exc, tb):
        return False


class _ScriptedAsyncClient:
    def __init__(self, handler, log):
        self._handler = handler
        self._log = log

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def request(self, method, url, **kwargs):
        m = str(method or "GET").upper()
        headers = kwargs.get("headers") or {}
        self._log.append((m, url, headers, kwargs.get("json"), kwargs.get("params")))
        return self._handler(m, url, kwargs)

    async def post(self, url, **kwargs):
        return await self.request("POST", url, **kwargs)

    async def get(self, url, **kwargs):
        return await self.request("GET", url, **kwargs)

    def stream(self, method, url, **kwargs):
        headers = kwargs.get("headers") or {}
        self._log.append((f"STREAM:{method}", url, headers, kwargs.get("json"), kwargs.get("params")))
        return _MockStreamCtx(self._handler(method, url, kwargs))


def _patch_client(handler):
    log = []

    def _factory(*args, **kwargs):
        return _ScriptedAsyncClient(handler, log)

    return log, _factory


class SoonStudioFullAlignmentTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.soon_provider = {
            "id": "soonstudio",
            "name": "SoonStudio",
            "base_url": "https://api.soonstudio.ai/v1",
            "protocol": "openai",
            "model_groups": {},
            "model_protocols": {},
            "image_models": ["gpt-image-2.6", "bria/text-to-image", "runware:400@1"],
            "chat_models": ["gpt-5.4", "gpt-4.1"],
            "video_models": [
                "kling-v2-1",
                "viduq2",
                "MiniMax-H3-Pro",
                "MiniMax-Hailuo-02",
                "doubao-seedance-1-5-pro",
                "wan2.6-t2v",
                "higgsfield-v1",
                "lightricks/ltx-2.3-pro/text-to-video",
                "future-new-video-model",
            ],
        }

    def test_balance_402_errors_and_task_id_headers(self):
        tid = main.new_soonstudio_task_id("vid")
        self.assertTrue(tid.startswith("vid-"))
        hdrs = main.api_headers(provider=self.soon_provider, model="gpt-5.4", studio_task_id=tid)
        with patch.object(main, "provider_env_key_value", return_value="sk-test-soonstudio"):
            hdrs = main.api_headers(provider=self.soon_provider, model="gpt-5.4", studio_task_id=tid)
        self.assertEqual(hdrs.get("X-Studio-Task-Id"), tid)

        self.assertIn("余额不足", main.friendly_image_error_detail('{"error":"insufficient balance"}', "1024x1024", "gpt-image-2.6", status_code=402))
        self.assertIn("余额不足", main.friendly_video_error_detail("payment required", status_code=402))
        self.assertIn("余额不足", main.friendly_chat_error_detail("", "gpt-5.4", self.soon_provider, status_code=402))

    async def test_async_image_prefers_poll_url_with_zh_language(self):
        def handler(method, url, kwargs):
            if "custom-poll/task-999" in url:
                return _MockResponse(200, {
                    "status": "succeeded",
                    "data": [{"url": "https://cdn.soonstudio.ai/img/out.png"}],
                })
            return _MockResponse(404, {"error": f"unexpected {url}"})

        log, factory = _patch_client(handler)
        raw_submit = {
            "task_id": "task-999",
            "pollUrl": "https://api.soonstudio.ai/v1/images/custom-poll/task-999",
        }
        self.assertEqual(
            main.extract_image_poll_url(raw_submit, self.soon_provider),
            "https://api.soonstudio.ai/v1/images/custom-poll/task-999",
        )
        fake_client = _ScriptedAsyncClient(handler, log)
        with patch.object(main, "provider_env_key_value", return_value="sk-test"):
            payload = await main.fetch_image_task_payload(
                fake_client,
                "task-999",
                provider=self.soon_provider,
                model="Dola-Seedream-5.0-Flash",
                poll_url=raw_submit["pollUrl"],
            )
        self.assertEqual(payload["status"], "succeeded")
        self.assertEqual(len(log), 1)
        self.assertIn("custom-poll/task-999", log[0][1])
        self.assertIn("language=zh", log[0][1])

    async def test_runware_image_manual_recovery_polls_runware_requests(self):
        task_uuid = "7a1d2a7e-4b78-44f2-9d72-1234567890ab"
        rw_url = "https://cdn.runware.example/img.png"

        def handler(method, url, kwargs):
            self.assertEqual(method, "GET")
            self.assertIn(f"/runware/requests/{task_uuid}", url)
            return _MockResponse(200, {
                "data": [{"taskUUID": task_uuid, "status": "success", "imageURL": rw_url}],
            })

        log, factory = _patch_client(handler)
        with (
            patch.object(main, "get_api_provider", return_value=self.soon_provider),
            patch.object(main, "provider_env_key_value", return_value="sk-test"),
            patch.object(main, "shared_async_http_client", side_effect=factory),
            patch.object(main, "_UPSTREAM_TASK_META", {}),
            patch.object(main, "CANVAS_TASKS", {}),
            patch.object(main, "_finalize_recovered_image_query", new=AsyncMock(return_value={"status": "succeeded", "images": ["/output/recovered.png"]})),
        ):
            res = await main.query_image_task(main.ImageTaskQueryRequest(
                provider_id="soonstudio",
                task_id=task_uuid,
                model="runware:400@1",
                prompt="studio shot",
            ))
        self.assertEqual(res["status"], "succeeded")
        self.assertEqual(len(log), 1)
        self.assertEqual(log[0][2].get("x-studio-channel-group"), "runware")

    async def test_fal_image_and_fal_video_headers_submit_poll_and_recovery(self):
        def img_handler(method, url, kwargs):
            if method == "POST" and url == "https://api.soonstudio.ai/fal/bria/text-to-image":
                return _MockResponse(200, {
                    "request_id": "fal-img-123",
                    "status_url": "https://api.soonstudio.ai/fal/bria/text-to-image/requests/fal-img-123/status",
                    "response_url": "https://api.soonstudio.ai/fal/bria/text-to-image/requests/fal-img-123",
                })
            if method == "GET" and url.endswith("/requests/fal-img-123/status"):
                return _MockResponse(200, {"status": "COMPLETED"})
            if method == "GET" and url.endswith("/requests/fal-img-123"):
                return _MockResponse(200, {"images": [{"url": "https://cdn.fal.ai/out.png"}]})
            return _MockResponse(404, {"error": f"unexpected {method} {url}"})

        img_log, img_factory = _patch_client(img_handler)
        with (
            patch.object(main, "provider_env_key_value", return_value="sk-test"),
            patch.object(main, "shared_async_http_client", side_effect=img_factory),
            patch.object(main, "report_canvas_task_progress", new=AsyncMock()),
            patch.object(main, "soonstudio_video_media_url", new=AsyncMock(return_value="")),
            patch.object(main.asyncio, "sleep", new=AsyncMock()),
        ):
            item, raw = await main.generate_soonstudio_fal_image(
                "clean product",
                "1024x1024",
                "bria/text-to-image",
                provider=self.soon_provider,
            )
        self.assertEqual(item, {"type": "url", "value": "https://cdn.fal.ai/out.png"})
        submit_hdrs = img_log[0][2]
        self.assertNotIn("x-studio-request-model", {k.lower() for k in submit_hdrs})
        self.assertTrue(submit_hdrs.get("X-Studio-Task-Id"))
        self.assertNotIn("x-studio-channel-group", {k.lower() for k in submit_hdrs})

        # Fal video submit & manual recovery
        def vid_handler(method, url, kwargs):
            if method == "POST" and url == "https://api.soonstudio.ai/fal/lightricks/ltx-2.3-pro/text-to-video":
                return _MockResponse(200, {
                    "request_id": "fal-vid-456",
                    "status_url": "https://api.soonstudio.ai/fal/lightricks/ltx-2.3-pro/text-to-video/requests/fal-vid-456/status",
                    "response_url": "https://api.soonstudio.ai/fal/lightricks/ltx-2.3-pro/text-to-video/requests/fal-vid-456",
                })
            if method == "GET" and url.endswith("/requests/fal-vid-456/status"):
                return _MockResponse(200, {"status": "COMPLETED"})
            if method == "GET" and url.endswith("/requests/fal-vid-456"):
                return _MockResponse(200, {"video": {"url": "https://cdn.fal.ai/vid.mp4"}})
            return _MockResponse(404, {"error": f"unexpected {method} {url}"})

        vid_log, vid_factory = _patch_client(vid_handler)
        meta_store = {}
        with (
            patch.object(main, "get_api_provider", return_value=self.soon_provider),
            patch.object(main, "provider_env_key_value", return_value="sk-test"),
            patch.object(main, "shared_async_http_client", side_effect=vid_factory),
            patch.object(main, "_UPSTREAM_TASK_META", meta_store),
            patch.object(main, "CANVAS_TASKS", {}),
            patch.object(main, "_soonstudio_download_video_urls", new=AsyncMock(return_value=["/output/fal_vid.mp4"])),
            patch.object(main, "save_remote_video_to_output", new=AsyncMock(return_value="/output/fal_vid.mp4")),
            patch.object(main.asyncio, "sleep", new=AsyncMock()),
        ):
            out = await main.generate_soonstudio_video(
                main.CanvasVideoRequest(
                    prompt="aerial mountain",
                    provider_id="soonstudio",
                    model="lightricks/ltx-2.3-pro/text-to-video",
                    duration=6,
                ),
                self.soon_provider,
                "lightricks/ltx-2.3-pro/text-to-video",
            )
            self.assertEqual(out["videos"], ["/output/fal_vid.mp4"])
            self.assertNotIn("x-studio-request-model", {k.lower() for k in vid_log[0][2]})

            rec = await main.query_video_task(main.ImageTaskQueryRequest(
                provider_id="soonstudio",
                task_id="fal-vid-456",
                model="lightricks/ltx-2.3-pro/text-to-video",
            ))
            self.assertEqual(rec["status"], "succeeded")

    async def test_all_soonstudio_official_vendor_video_routes_and_v2_fallback(self):
        cases = [
            (
                "kling-v2-1",
                [],
                "/kling/v1/videos/text2video",
                lambda m, u, kw: (
                    _MockResponse(200, {"data": {"task_id": "kl-1"}})
                    if m == "POST"
                    else _MockResponse(200, {"data": {"task_status": "succeed", "task_result": {"videos": [{"url": "https://cdn/kling.mp4"}]}}})
                ),
                lambda log: self.assertIn("/kling/v1/videos/text2video/kl-1", log[1][1]),
            ),
            (
                "viduq2",
                [],
                "/vidu/v2/text2video",
                lambda m, u, kw: (
                    _MockResponse(200, {"task_id": "vd-1"})
                    if m == "POST"
                    else _MockResponse(200, {"state": "success", "creations": [{"url": "https://cdn/vidu.mp4"}]})
                ),
                lambda log: self.assertIn("/vidu/v2/tasks/vd-1/creations", log[1][1]),
            ),
            (
                "MiniMax-H3-Pro",
                [],
                "/minimax/v2/video_generation",
                lambda m, u, kw: (
                    _MockResponse(200, {"task_id": "mm2-1"})
                    if m == "POST"
                    else _MockResponse(200, {"status": "Success", "file": {"download_url": "https://cdn/mm2.mp4"}})
                ),
                lambda log: self.assertIn("/minimax/v2/query/video_generation/mm2-1", log[1][1]),
            ),
            (
                "MiniMax-Hailuo-02",
                [],
                "/minimax/v1/video_generation",
                lambda m, u, kw: (
                    _MockResponse(200, {"task_id": "mm1-1"})
                    if m == "POST"
                    else (
                        _MockResponse(200, {"status": "Success", "file_id": "file-99"})
                        if "query/video_generation" in u
                        else _MockResponse(200, {"file": {"download_url": "https://cdn/mm1.mp4"}})
                    )
                ),
                lambda log: self.assertIn("/minimax/v1/files/retrieve", log[2][1]),
            ),
            (
                "doubao-seedance-1-5-pro",
                [main.AIReference(url="https://cdn.example/frame.png", name="frame")],
                "/seedance/v3/contents/generations/tasks",
                lambda m, u, kw: (
                    _MockResponse(200, {"id": "sd3-1"})
                    if m == "POST"
                    else _MockResponse(200, {"status": "succeeded", "content": {"video_url": "https://cdn/sd3.mp4"}})
                ),
                lambda log: self.assertEqual((log[0][3] or {}).get("ratio"), "adaptive"),
            ),
            (
                "wan2.6-t2v",
                [],
                "/qwen/api/v1/services/aigc/video-generation/video-synthesis",
                lambda m, u, kw: (
                    _MockResponse(200, {"output": {"task_id": "qw-1"}})
                    if m == "POST"
                    else _MockResponse(200, {"output": {"task_status": "SUCCEEDED", "video_url": "https://cdn/qwen.mp4"}})
                ),
                lambda log: self.assertEqual(log[0][2].get("X-DashScope-Async"), "enable"),
            ),
            (
                "higgsfield-v1",
                [],
                "/higgsfield/generate",
                lambda m, u, kw: (
                    _MockResponse(200, {"task_id": "hf-1"})
                    if m == "POST" and u.endswith("/higgsfield/generate")
                    else _MockResponse(200, {"status": "completed", "results": {"raw": {"url": "https://cdn/hf.mp4"}}})
                ),
                lambda log: (
                    self.assertEqual(log[1][0], "POST"),
                    self.assertIn("/higgsfield/feed/hf-1", log[1][1]),
                ),
            ),
            (
                "future-brand-new-model-x",
                [],
                "/v2/videos/generations",
                lambda m, u, kw: (
                    _MockResponse(200, {"task_id": "v2-1"})
                    if m == "POST"
                    else _MockResponse(200, {"status": "succeeded", "video_url": "https://cdn/v2.mp4"})
                ),
                lambda log: self.assertIn("/v2/videos/generations/v2-1", log[1][1]),
            ),
        ]

        for model_id, refs, expected_submit_suffix, handler, extra_check in cases:
            with self.subTest(model=model_id):
                log, factory = _patch_client(handler)
                with (
                    patch.object(main, "provider_env_key_value", return_value="sk-test"),
                    patch.object(main, "shared_async_http_client", side_effect=factory),
                    patch.object(main, "report_canvas_task_progress", new=AsyncMock()),
                    patch.object(main, "_soonstudio_collect_video_media", new=AsyncMock(return_value=([(r.url, "first_frame") for r in refs], [], []))),
                    patch.object(main, "_soonstudio_download_video_urls", new=AsyncMock(return_value=[f"/output/{model_id}.mp4"])),
                    patch.object(main.asyncio, "sleep", new=AsyncMock()),
                ):
                    out = await main.generate_soonstudio_video(
                        main.CanvasVideoRequest(
                            prompt="sunset drone",
                            provider_id="soonstudio",
                            model=model_id,
                            duration=5,
                            resolution="720p",
                            aspect_ratio="16:9",
                            images=refs,
                        ),
                        self.soon_provider,
                        model_id,
                    )
                self.assertEqual(out["videos"], [f"/output/{model_id}.mp4"])
                self.assertTrue(log[0][1].endswith(expected_submit_suffix), f"{model_id} hit {log[0][1]}")
                extra_check(log)

        # Explicit model_protocols override wins over model name heuristic
        custom_provider = dict(self.soon_provider, model_protocols={"alias-model": "soonstudio-kling"})
        self.assertEqual(main.resolve_soonstudio_video_route(custom_provider, "alias-model"), "kling")
        self.assertEqual(main.effective_protocol(custom_provider, "alias-model"), "openai")

    async def test_gpt5_responses_api_routing_and_streaming(self):
        self.assertTrue(main.is_soonstudio_responses_chat_model(self.soon_provider, "gpt-5.4"))
        self.assertTrue(main.is_soonstudio_responses_chat_model(self.soon_provider, "gpt-6"))
        self.assertFalse(main.is_soonstudio_responses_chat_model(self.soon_provider, "gpt-4.1"))
        override_provider = dict(self.soon_provider, model_protocols={"custom-chat": "soonstudio-responses"})
        self.assertTrue(main.is_soonstudio_responses_chat_model(override_provider, "custom-chat"))
        self.assertEqual(main.effective_protocol(override_provider, "custom-chat"), "openai")

        converted = main.chat_messages_to_responses_payload(
            "gpt-5.4",
            [
                {"role": "system", "content": "be concise"},
                {"role": "user", "content": [{"type": "text", "text": "check img"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAA"}}]},
            ],
            stream=True,
            reasoning_opts={"reasoning_effort": "medium"},
            tools=main.SMART_CANVAS_AGENT_TOOLS,
            tool_choice="auto",
        )
        self.assertEqual(converted["reasoning"], {"effort": "medium"})
        self.assertEqual(converted["tools"][0]["name"], "plan_canvas_operations")
        self.assertEqual(converted["input"][1]["content"][1]["type"], "input_image")

        def sse_handler(method, url, kwargs):
            self.assertEqual(url, "https://api.soonstudio.ai/v1/responses")
            lines = [
                'event: response.reasoning_summary_text.delta',
                'data: {"type":"response.reasoning_summary_text.delta","delta":"think "}',
                '',
                'event: response.output_item.added',
                'data: {"type":"response.output_item.added","output_index":0,"item":{"id":"fc_1","type":"function_call","name":"plan_canvas_operations"}}',
                '',
                'event: response.function_call_arguments.delta',
                'data: {"type":"response.function_call_arguments.delta","item_id":"fc_1","output_index":0,"delta":"{\\"action\\":\\"chat\\"}"}',
                '',
                'event: response.output_text.delta',
                'data: {"type":"response.output_text.delta","delta":"Hello GPT-5"}',
                '',
                'event: response.completed',
                'data: {"type":"response.completed","response":{"usage":{"total_tokens":42}}}',
                '',
            ]
            return _MockResponse(200, headers={"content-type": "text/event-stream"}, lines=lines)

        sse_log, sse_factory = _patch_client(sse_handler)
        events = []
        with patch.object(main, "shared_async_http_client", side_effect=sse_factory):
            async for ev in main.iter_soonstudio_responses_stream(
                "https://api.soonstudio.ai/v1",
                {"Authorization": "Bearer sk-test"},
                self.soon_provider,
                "gpt-5.4",
                [{"role": "user", "content": "hi"}],
            ):
                events.append(ev)
        self.assertTrue(sse_log[0][2].get("X-Studio-Task-Id"))
        self.assertEqual([e["delta"] for e in events if e["type"] == "reasoning"], ["think "])
        self.assertEqual([e["delta"] for e in events if e["type"] == "delta"], ["Hello GPT-5"])
        self.assertEqual([e["name"] for e in events if e["type"] == "tool_call_delta"], ["plan_canvas_operations"])
        done_evt = [e for e in events if e["type"] == "done"][0]
        self.assertEqual(done_evt["usage"], {"total_tokens": 42})

    async def test_catalog_enrichment_and_summary_routes(self):
        def api_handler(method, url, kwargs):
            if url == "https://api.soonstudio.ai/v1/models":
                return _MockResponse(200, {"data": [{"id": "gpt-4.1"}, {"id": "future-new-video"}]})
            if url == "https://api.soonstudio.ai/v1/model-catalog":
                return _MockResponse(200, {
                    "data": [
                        {"id": "wan2.6-t2v", "name": "万相 2.6", "primary_type": "video", "groups": ["qwen-official"]},
                        {"id": "lightricks/ltx-2.3-pro/text-to-video", "name": "LTX 2.3 Pro", "primary_type": "video", "groups": ["fal"]},
                        {"id": "gpt-5.4", "name": "GPT-5.4", "primary_type": "chat", "groups": ["default"]},
                    ]
                })
            if url == "https://api.soonstudio.ai/v1/model-groups":
                return _MockResponse(200, {"data": [{"id": "default"}, {"id": "runware"}, {"id": "qwen-official"}]})
            if url == "https://api.soonstudio.ai/v1/account/balance":
                return _MockResponse(200, {"balance": 12.5, "used": 2.5, "currency": "USD"})
            if url == "https://api.soonstudio.ai/v1/api-key/usage":
                tid = (kwargs.get("params") or {}).get("task_id")
                return _MockResponse(200, {"data": [{"task_id": tid or "t-1", "cost": 0.12}]})
            return _MockResponse(404, {"error": f"unexpected {url}"})

        api_log, api_factory = _patch_client(api_handler)
        with patch.object(main.httpx, "AsyncClient", side_effect=api_factory):
            fetched = await main.fetch_models_from_upstream("https://api.soonstudio.ai/v1", "sk-test", "openai")

        self.assertIn("wan2.6-t2v", fetched["video_models"])
        self.assertIn("lightricks/ltx-2.3-pro/text-to-video", fetched["video_models"])
        self.assertEqual(fetched["model_names_hint"].get("wan2.6-t2v"), "万相 2.6")
        self.assertEqual(fetched["model_groups_hint"].get("wan2.6-t2v"), "qwen-official")
        self.assertNotIn("lightricks/ltx-2.3-pro/text-to-video", fetched["model_groups_hint"])
        valid_hints = main.SOONSTUDIO_MODEL_ROUTE_OPTIONS | {"openai", "gemini"}
        for route_hint in fetched["model_routes_hint"].values():
            self.assertIn(route_hint, valid_hints)
        self.assertIn("runware", fetched["soonstudio_groups"])

        with (
            patch.object(main, "get_api_provider_exact", return_value=self.soon_provider),
            patch.object(main, "provider_env_key_value", return_value="sk-test"),
            patch.object(main.httpx, "AsyncClient", side_effect=api_factory),
        ):
            summary = await main.soonstudio_account_summary(main.SoonStudioManagePayload(
                provider_id="soonstudio",
                task_id="req-trace-77",
            ))
            self.assertEqual(summary["balance"]["remaining"], 12.5)
            self.assertEqual(summary["usage"]["records"][0]["task_id"], "req-trace-77")
            self.assertIn("qwen-official", summary["groups"])

            catalog = await main.soonstudio_model_catalog(main.SoonStudioManagePayload(
                provider_id="soonstudio",
            ))
            self.assertEqual(catalog["total"], 3)
            self.assertIn("gpt-5.4", catalog["grouped"]["chat"])


if __name__ == "__main__":
    unittest.main()

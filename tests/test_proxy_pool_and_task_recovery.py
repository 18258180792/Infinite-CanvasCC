import asyncio
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main

REAL_ASYNC_CLIENT = httpx.AsyncClient
PNG_BYTES = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc```\x00\x00"
    b"\x00\x04\x00\x01\xf6\x178U\x00\x00\x00\x00IEND\xaeB`\x82"
)


class ProxyPoolAndTaskRecoveryTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await main.close_shared_http_clients()

    async def asyncTearDown(self):
        await main.close_shared_http_clients()

    async def test_shared_client_rebuilds_on_proxy_toggle_and_retires_safely(self):
        proxies = {"https": "http://127.0.0.1:7897"}
        built = []

        def fake_build(default_timeout, limits, trust_env, follow_redirects):
            client = REAL_ASYNC_CLIENT(transport=httpx.MockTransport(lambda req: httpx.Response(200)), trust_env=False)
            built.append((client, trust_env, main._current_proxy_signature(trust_env)))
            return client

        with (
            patch.object(main.urllib.request, "getproxies", side_effect=lambda: dict(proxies)),
            patch.object(main, "_build_shared_async_client", side_effect=fake_build),
        ):
            async with main.shared_async_http_client(trust_env=True) as old_client:
                raw_old = old_client._client
                self.assertEqual(old_client._proxy_sig, (("https", "http://127.0.0.1:7897"),))
                # Turn off proxy while old_client is still in flight.
                proxies.clear()
                async with main.shared_async_http_client(trust_env=True) as new_client:
                    raw_new = new_client._client
                    self.assertIsNot(raw_old, raw_new)
                    self.assertEqual(new_client._proxy_sig, ())
                    self.assertFalse(raw_old.is_closed, "in-flight client must not be closed mid-request")
                self.assertFalse(raw_old.is_closed)
            # Once the in-flight context exits, the retired client is closed cleanly.
            self.assertTrue(raw_old.is_closed)
            self.assertFalse(raw_new.is_closed)

    def test_missing_socksio_falls_back_cleanly(self):
        calls = []

        def fake_ctor(**kwargs):
            calls.append(kwargs)
            if kwargs.get("trust_env"):
                raise ImportError("Using SOCKS proxy, but the 'socksio' package is not installed.")
            return REAL_ASYNC_CLIENT(transport=httpx.MockTransport(lambda req: httpx.Response(200)), trust_env=False)

        timeout = httpx.Timeout(10.0)
        limits = httpx.Limits(max_connections=10)
        with (
            patch.object(main, "_ORIGINAL_HTTPX_ASYNC_CLIENT", side_effect=fake_ctor),
            patch.object(
                main.urllib.request,
                "getproxies",
                return_value={"all": "socks5://127.0.0.1:7897", "https": "127.0.0.1:7897"},
            ),
            patch.object(main, "LOG", Mock()),
        ):
            main._build_shared_async_client(timeout, limits, True, False)
            self.assertEqual(calls[-1].get("proxy"), "http://127.0.0.1:7897")
            self.assertFalse(calls[-1].get("trust_env"))

        calls.clear()
        with (
            patch.object(main, "_ORIGINAL_HTTPX_ASYNC_CLIENT", side_effect=fake_ctor),
            patch.object(main.urllib.request, "getproxies", return_value={"all": "socks5://127.0.0.1:7897"}),
            patch.object(main, "LOG", Mock()),
        ):
            main._build_shared_async_client(timeout, limits, True, False)
            self.assertNotIn("proxy", calls[-1])
            self.assertFalse(calls[-1].get("trust_env"))

    async def test_post_with_safe_proxy_fallback_only_retries_local_proxy_connect_errors(self):
        proxies = {"https": "http://127.0.0.1:7897"}
        provider = {"id": "soonstudio", "base_url": "https://api.soonstudio.ai/v1"}
        seen = []

        def build_for_mode(default_timeout, limits, trust_env, follow_redirects):
            def handler(req: httpx.Request):
                seen.append(trust_env)
                if trust_env:
                    raise httpx.ProxyError("local proxy down", request=req)
                return httpx.Response(200, json={"ok": True})

            return REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), trust_env=False)

        with (
            patch.object(main.urllib.request, "getproxies", side_effect=lambda: dict(proxies)),
            patch.object(main, "_build_shared_async_client", side_effect=build_for_mode),
            patch.object(main, "LOG", Mock()),
        ):
            async with main.shared_async_http_client(trust_env=True) as client:
                resp = await main.post_with_safe_proxy_fallback(
                    client, "https://api.soonstudio.ai/v1/images/generations", provider=provider, json={"a": 1}
                )
        self.assertEqual(resp.json(), {"ok": True})
        self.assertEqual(seen, [True, False])

        # Mid-flight ReadError or ReadTimeout must NEVER retry POST.
        for exc_cls in (httpx.ReadError, httpx.ReadTimeout):
            seen.clear()
            await main.close_shared_http_clients()

            def build_midflight_error(default_timeout, limits, trust_env, follow_redirects):
                def handler(req: httpx.Request):
                    seen.append(trust_env)
                    raise exc_cls("lost mid-flight", request=req)

                return REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), trust_env=False)

            with (
                patch.object(main.urllib.request, "getproxies", side_effect=lambda: dict(proxies)),
                patch.object(main, "_build_shared_async_client", side_effect=build_midflight_error),
                patch.object(main, "LOG", Mock()),
            ):
                async with main.shared_async_http_client(trust_env=True) as client:
                    with self.assertRaises(exc_cls):
                        await main.post_with_safe_proxy_fallback(
                            client, "https://api.soonstudio.ai/v1/images/generations", provider=provider, json={"a": 1}
                        )
            self.assertEqual(seen, [True])

    async def test_soonstudio_and_grsai_bind_upstream_task_id_immediately_and_preserve_on_poll_drop(self):
        cases = [
            {
                "name": "soonstudio",
                "provider": {
                    "id": "soonstudio",
                    "name": "SoonStudio",
                    "base_url": "https://api.soonstudio.ai/v1",
                    "protocol": "openai",
                    "image_request_mode": "openai",
                    "image_models": ["Dola-Seedream-5.0-Flash"],
                },
                "model": "Dola-Seedream-5.0-Flash",
                "submit_reply": {"task_id": "soon-task-999", "status": "IN_PROGRESS"},
                "expected_id": "soon-task-999",
            },
            {
                "name": "grsai-apimart",
                "provider": {
                    "id": "grsai",
                    "name": "Grsai API",
                    "base_url": "https://grsai.dakka.com.cn",
                    "protocol": "apimart",
                    "image_request_mode": "openai",
                    "image_models": ["nano-banana-2"],
                },
                "model": "nano-banana-2",
                "submit_reply": {"code": 200, "data": [{"task_id": "grsai-apimart-888"}]},
                "expected_id": "grsai-apimart-888",
            },
            {
                "name": "grsai-native",
                "provider": {
                    "id": "grsai",
                    "name": "Grsai Native",
                    "base_url": "https://grsaiapi.com",
                    "protocol": "openai",
                    "image_request_mode": "grsai",
                    "image_models": ["nano-banana-2"],
                },
                "model": "nano-banana-2",
                "submit_reply": {"id": "grsai-native-777", "status": "running"},
                "expected_id": "grsai-native-777",
            },
        ]

        for case in cases:
            with self.subTest(case=case["name"]):
                await main.close_shared_http_clients()
                local_task_id = f"local_{case['name']}"
                task_store = {
                    local_task_id: {
                        "id": local_task_id,
                        "status": "queued",
                        "stage": "queued",
                        "upstream_task_id": "",
                    }
                }
                observed_during_poll = []

                def handler(req: httpx.Request):
                    if req.method == "POST":
                        return httpx.Response(200, json=case["submit_reply"])
                    observed_during_poll.append((
                        task_store[local_task_id].get("upstream_task_id"),
                        task_store[local_task_id].get("stage"),
                    ))
                    raise httpx.RemoteProtocolError("proxy closed during poll", request=req)

                transport = httpx.MockTransport(handler)
                payload = main.OnlineImageRequest(
                    prompt="test prompt",
                    provider_id=case["provider"]["id"],
                    model=case["model"],
                )
                with (
                    patch.object(main, "get_api_provider", return_value=case["provider"]),
                    patch.object(main, "provider_env_key_value", return_value="sk-test"),
                    patch.object(main, "CANVAS_TASKS", task_store),
                    patch.object(main, "IMAGE_TASK_POLL_MAX_CONSECUTIVE_ERRORS", 0),
                    patch.object(main.asyncio, "sleep", new=AsyncMock()),
                    patch.object(main, "_notify_canvas_task_ws", new=AsyncMock()),
                    patch.object(main, "LOG", Mock()),
                    patch.object(
                        main,
                        "_build_shared_async_client",
                        side_effect=lambda *a, **kw: REAL_ASYNC_CLIENT(transport=transport, trust_env=False),
                    ),
                ):
                    await main.run_canvas_image_task(local_task_id, payload)

                self.assertGreaterEqual(len(observed_during_poll), 1)
                self.assertEqual(observed_during_poll[0], (case["expected_id"], "polling"))
                self.assertEqual(task_store[local_task_id]["status"], "failed")
                self.assertEqual(task_store[local_task_id]["upstream_task_id"], case["expected_id"])

    async def test_wait_for_image_task_recovers_from_transient_remote_protocol_errors_in_live_mode(self):
        provider = {
            "id": "soonstudio",
            "base_url": "https://api.soonstudio.ai/v1",
            "protocol": "openai",
        }
        attempts = 0

        def handler(req: httpx.Request):
            nonlocal attempts
            attempts += 1
            if attempts <= 2:
                raise httpx.RemoteProtocolError("proxy restarted mid-poll", request=req)
            return httpx.Response(200, json={"status": "SUCCESS", "data": {"url": "https://cdn.example.test/ok.png"}})

        transport = httpx.MockTransport(handler)
        with (
            patch.object(main, "provider_env_key_value", return_value="sk-test"),
            patch.object(main.urllib.request, "getproxies", return_value={}),
            patch.object(main.asyncio, "sleep", new=AsyncMock()),
            patch.object(main, "LOG", Mock()),
            patch.object(
                main,
                "_build_shared_async_client",
                side_effect=lambda *a, **kw: REAL_ASYNC_CLIENT(transport=transport, trust_env=False),
            ),
        ):
            async with main.shared_async_http_client(trust_env=True) as client:
                result = await main.wait_for_image_task(client, "task-recover-1", provider=provider)
        self.assertEqual(result["status"], "SUCCESS")
        self.assertEqual(attempts, 3)

    async def test_save_ai_image_to_output_falls_back_to_direct_on_remote_protocol_error(self):
        source_url = "https://cdn.example.test/generated.png"
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            assets = root / "assets"
            output = assets / "output"
            previews = root / "previews"
            output.mkdir(parents=True)

            def build_client(default_timeout, limits, trust_env, follow_redirects):
                def handler(req: httpx.Request):
                    if trust_env:
                        raise httpx.RemoteProtocolError("proxy cut connection", request=req)
                    return httpx.Response(
                        200,
                        headers={"Content-Type": "image/png"},
                        content=PNG_BYTES,
                        request=req,
                    )

                return REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), trust_env=False)

            with (
                patch.object(main, "ASSETS_DIR", str(assets)),
                patch.object(main, "OUTPUT_OUTPUT_DIR", str(output)),
                patch.object(main, "MEDIA_PREVIEW_DIR", str(previews)),
                patch.object(main.urllib.request, "getproxies", return_value={"https": "http://127.0.0.1:7897"}),
                patch.object(main, "LOG", Mock()),
                patch.object(main, "_build_shared_async_client", side_effect=build_client),
            ):
                saved = await main.save_ai_image_to_output({"type": "url", "value": source_url}, name_stem="proj_ok")

            self.assertTrue(saved.startswith("/assets/output/proj_ok.png"))
            self.assertEqual((output / "proj_ok.png").read_bytes(), PNG_BYTES)

    async def test_image_task_query_supports_grsai_native_modelscope_and_metadata(self):
        grsai_provider = {
            "id": "grsai",
            "name": "Grsai",
            "base_url": "https://grsaiapi.com",
            "protocol": "openai",
            "image_request_mode": "grsai",
        }
        seen_grsai = []

        def grsai_handler(req: httpx.Request):
            seen_grsai.append(req)
            return httpx.Response(
                200,
                json={"status": "succeeded", "results": [{"url": "https://cdn.example.test/grsai.png"}]},
            )

        with (
            patch.object(main, "get_api_provider", return_value=grsai_provider),
            patch.object(main, "provider_env_key_value", return_value="sk-grsai"),
            patch.object(main.urllib.request, "getproxies", return_value={}),
            patch.object(main, "generated_image_project_name", return_value="MyProj"),
            patch.object(main, "save_ai_image_to_output", new=AsyncMock(return_value="/assets/output/MyProj_sunset.png")),
            patch.object(main, "image_output_meta", return_value={"url": "/assets/output/MyProj_sunset.png", "kind": "image"}),
            patch.object(main, "save_to_history", new=Mock()),
            patch.object(main, "GLOBAL_LOOP", None),
            patch.object(
                main,
                "_build_shared_async_client",
                side_effect=lambda *a, **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(grsai_handler), trust_env=False),
            ),
        ):
            res = await main.query_image_task(
                main.ImageTaskQueryRequest(
                    provider_id="grsai",
                    task_id="grsai-t1",
                    model="nano-banana-2",
                    prompt="sunset cat",
                    canvas_id="cv-1",
                )
            )
        self.assertEqual(res["status"], "succeeded")
        self.assertEqual(res["prompt"], "sunset cat")
        self.assertEqual(res["model"], "nano-banana-2")
        self.assertEqual(res["project_name"], "MyProj")
        self.assertEqual(seen_grsai[0].url.path, "/v1/api/result")
        self.assertEqual(seen_grsai[0].url.params.get("id"), "grsai-t1")

        await main.close_shared_http_clients()
        ms_provider = {"id": "modelscope", "name": "ModelScope", "base_url": "https://api-inference.modelscope.cn/v1"}
        seen_ms = []

        def ms_handler(req: httpx.Request):
            seen_ms.append(req)
            return httpx.Response(200, json={"task_status": "SUCCEED", "output_images": ["https://cdn.example.test/ms.png"]})

        with (
            patch.object(main, "get_api_provider", return_value=ms_provider),
            patch.object(main, "modelscope_api_key", return_value="ms-token"),
            patch.object(main.urllib.request, "getproxies", return_value={}),
            patch.object(main, "save_ai_image_to_output", new=AsyncMock(return_value="/assets/output/ms.png")),
            patch.object(main, "image_output_meta", return_value={"url": "/assets/output/ms.png", "kind": "image"}),
            patch.object(main, "save_to_history", new=Mock()),
            patch.object(main, "GLOBAL_LOOP", None),
            patch.object(
                main,
                "_build_shared_async_client",
                side_effect=lambda *a, **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(ms_handler), trust_env=False),
            ),
        ):
            ms_res = await main.query_image_task(main.ImageTaskQueryRequest(provider_id="modelscope", task_id="ms-t1"))
        self.assertEqual(ms_res["status"], "succeeded")
        self.assertEqual(seen_ms[0].url.path, "/v1/tasks/ms-t1")
        self.assertEqual(seen_ms[0].headers.get("x-modelscope-task-type"), "image_generation")

    async def test_grsai_native_uses_async_reply_type_quality_and_strips_v1_on_result(self):
        grsai_provider = {
            "id": "grsai",
            "name": "Grsai",
            "base_url": "https://grsai.dakka.com.cn/v1",
            "protocol": "openai",
            "image_request_mode": "grsai",
        }
        seen_requests = []

        def success_handler(req: httpx.Request):
            seen_requests.append(req)
            if req.method == "POST":
                return httpx.Response(200, json={"id": "grsai-async-1", "status": "running"})
            return httpx.Response(
                200,
                json={"id": "grsai-async-1", "status": "succeeded", "results": [{"url": "https://cdn.example.test/sunburst.png"}]},
            )

        with (
            patch.object(main, "get_api_provider", return_value=grsai_provider),
            patch.object(main, "provider_env_key_value", return_value="sk-grsai"),
            patch.object(main.urllib.request, "getproxies", return_value={}),
            patch.object(main.asyncio, "sleep", new=AsyncMock()),
            patch.object(main, "report_canvas_task_progress", new=AsyncMock()),
            patch.object(
                main,
                "_build_shared_async_client",
                side_effect=lambda *a, **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(success_handler), trust_env=False),
            ),
        ):
            img, raw = await main.generate_ai_image(
                "sunburst test",
                "auto",
                "max",
                "gpt-image-2.6-sunburst",
                [],
                "grsai",
            )

        self.assertEqual(img["value"], "https://cdn.example.test/sunburst.png")
        self.assertEqual(raw["id"], "grsai-async-1")
        self.assertEqual(len(seen_requests), 2)
        post_req, get_req = seen_requests
        self.assertEqual(post_req.url.path, "/v1/api/generate")
        post_body = json.loads(post_req.content)
        self.assertEqual(post_body["replyType"], "async")
        self.assertEqual(post_body["quality"], "high")
        self.assertEqual(post_body["aspectRatio"], "1024x1024")
        self.assertEqual(get_req.url.path, "/v1/api/result")
        self.assertEqual(get_req.url.params.get("id"), "grsai-async-1")

        await main.close_shared_http_clients()

        def poll_400_handler(req: httpx.Request):
            if req.method == "POST":
                return httpx.Response(200, json={"id": "t-fail", "status": "running"})
            return httpx.Response(400, json={"id": "t-fail", "status": "violation", "error": "content policy"})

        with (
            patch.object(main, "get_api_provider", return_value=grsai_provider),
            patch.object(main, "provider_env_key_value", return_value="sk-grsai"),
            patch.object(main.urllib.request, "getproxies", return_value={}),
            patch.object(main.asyncio, "sleep", new=AsyncMock()),
            patch.object(main, "report_canvas_task_progress", new=AsyncMock()),
            patch.object(
                main,
                "_build_shared_async_client",
                side_effect=lambda *a, **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(poll_400_handler), trust_env=False),
            ),
        ):
            with self.assertRaises(main.HTTPException) as ctx:
                await main.generate_ai_image(
                    "violation test",
                    "1024x1024",
                    "auto",
                    "nano-banana-2",
                    [],
                    "grsai",
                )
        self.assertEqual(ctx.exception.status_code, 502)
        self.assertIn("Grsai 生图失败：content policy", ctx.exception.detail)
        self.assertEqual(getattr(ctx.exception, "upstream_task_id", None), "t-fail")

    async def test_grsai_task_query_handles_v1_base_url_and_400_error_payload(self):
        grsai_provider = {
            "id": "grsai",
            "name": "Grsai",
            "base_url": "https://grsai.dakka.com.cn/v1",
            "protocol": "openai",
            "image_request_mode": "grsai",
        }
        seen_grsai = []

        def grsai_400_handler(req: httpx.Request):
            seen_grsai.append(req)
            return httpx.Response(
                400,
                json={"id": "grsai-t400", "status": "failed", "error": "generate failed"},
            )

        with (
            patch.object(main, "get_api_provider", return_value=grsai_provider),
            patch.object(main, "provider_env_key_value", return_value="sk-grsai"),
            patch.object(main.urllib.request, "getproxies", return_value={}),
            patch.object(
                main,
                "_build_shared_async_client",
                side_effect=lambda *a, **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(grsai_400_handler), trust_env=False),
            ),
        ):
            res = await main.query_image_task(
                main.ImageTaskQueryRequest(
                    provider_id="grsai",
                    task_id="grsai-t400",
                    model="nano-banana-2",
                )
            )
        self.assertEqual(seen_grsai[0].url.path, "/v1/api/result")
        self.assertEqual(seen_grsai[0].url.params.get("id"), "grsai-t400")
        self.assertEqual(res["status"], "failed")
        self.assertEqual(res["error"], "Grsai 生图失败：generate failed")

    async def test_grsai_auto_converts_ratios_sizes_and_gpt_tiers(self):
        grsai_provider = {
            "id": "grsai",
            "name": "Grsai",
            "base_url": "https://grsai.dakka.com.cn",
            "protocol": "openai",
            "image_request_mode": "grsai",
        }
        seen_bodies = []

        def handler(req: httpx.Request):
            if req.method == "POST":
                seen_bodies.append(json.loads(req.content))
                return httpx.Response(200, json={"status": "succeeded", "results": [{"url": "https://cdn.example.test/ok.png"}]})
            return httpx.Response(200, json={"status": "succeeded", "results": [{"url": "https://cdn.example.test/ok.png"}]})

        with (
            patch.object(main, "get_api_provider", return_value=grsai_provider),
            patch.object(main, "provider_env_key_value", return_value="sk-grsai"),
            patch.object(main.urllib.request, "getproxies", return_value={}),
            patch.object(
                main,
                "_build_shared_async_client",
                side_effect=lambda *a, **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), trust_env=False),
            ),
        ):
            # 1) nano-banana-2 with non-standard pixel size 1584x2816 snaps to "9:16"
            await main.generate_ai_image("cat", "1584x2816", "auto", "nano-banana-2", [], "grsai", resolution="2k")
            # 2) gpt-image-2.6-sunburst with oversized 4096x4096 & quality="xhigh" -> clamps quality to "high"
            await main.generate_ai_image("sunburst", "4096x4096", "xhigh", "gpt-image-2.6-sunburst", [], "grsai")
            # 3) plain gpt-image-2.6 with 3840x2160, aspect_ratio="16:9", quality="high" -> ratio "16:9", no quality
            await main.generate_ai_image("plain gpt26", "3840x2160", "high", "gpt-image-2.6", [], "grsai", aspect_ratio="16:9")
            # 4) gpt-image-2.5-sunburst supports quality="xhigh"
            await main.generate_ai_image("sunburst25", "1024x1024", "xhigh", "gpt-image-2.5-sunburst", [], "grsai")

        self.assertEqual(len(seen_bodies), 4)
        self.assertEqual(seen_bodies[0]["aspectRatio"], "9:16")
        self.assertEqual(seen_bodies[0]["imageSize"], "2K")

        sb_w, sb_h = main.parse_size_pair(seen_bodies[1]["aspectRatio"])
        self.assertTrue(sb_w and sb_h)
        self.assertLessEqual(max(sb_w, sb_h), main.GPT_IMAGE2_MAX_EDGE)
        self.assertLessEqual(sb_w * sb_h, main.GPT_IMAGE2_MAX_PIXELS)
        self.assertEqual(seen_bodies[1]["quality"], "high")

        self.assertEqual(seen_bodies[2]["aspectRatio"], "16:9")
        self.assertNotIn("quality", seen_bodies[2])
        self.assertEqual(seen_bodies[3]["quality"], "xhigh")

    async def test_soonstudio_auto_converts_seedream_v55_gpt26_and_sunburst(self):
        soon_provider = {
            "id": "soonstudio",
            "name": "SoonStudio",
            "base_url": "https://api.soonstudio.ai/v1",
            "protocol": "openai",
            "image_request_mode": "openai",
        }
        seen_requests = []

        def handler(req: httpx.Request):
            seen_requests.append(req)
            return httpx.Response(200, json={"data": [{"url": "https://cdn.example.test/soon.png"}]})

        with (
            patch.object(main, "get_api_provider", return_value=soon_provider),
            patch.object(main, "provider_env_key_value", return_value="sk-soon"),
            patch.object(main.urllib.request, "getproxies", return_value={}),
            patch.object(
                main,
                "_build_shared_async_client",
                side_effect=lambda *a, **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), trust_env=False),
            ),
        ):
            # 1) seedream-v5.5 with 1.5k and 3k
            await main.generate_ai_image("sd 1.5k", "1536x1536", "auto", "seedream-v5.5", [], "soonstudio", resolution="1.5k")
            await main.generate_ai_image("sd 3k", "2496x2496", "auto", "seedream-v5.5", [], "soonstudio", resolution="3k")
            # 2) gpt-image-2.6 text-to-image and image-to-image
            await main.generate_ai_image("gpt26 t2i", "2048x1152", "high", "gpt-image-2.6", [], "soonstudio", aspect_ratio="16:9")
            await main.generate_ai_image(
                "gpt26 i2i", "2048x1152", "high", "gpt-image-2.6",
                [{"url": "https://cdn.example.test/ref.png", "kind": "image"}],
                "soonstudio", aspect_ratio="16:9",
            )
            # 3) gpt-image-2.6-sunburst with 4096x4096 and quality="max"
            await main.generate_ai_image("sunburst max", "4096x4096", "max", "gpt-image-2.6-sunburst", [], "soonstudio")

        self.assertEqual(len(seen_requests), 5)
        b0 = json.loads(seen_requests[0].content)
        b1 = json.loads(seen_requests[1].content)
        b2 = json.loads(seen_requests[2].content)
        b3 = json.loads(seen_requests[3].content)
        b4 = json.loads(seen_requests[4].content)

        self.assertEqual(b0["resolution"], "1.5k")
        self.assertEqual(b0["mode"], "text-to-image")
        self.assertEqual(b1["resolution"], "2k")
        self.assertEqual(b1["mode"], "text-to-image")

        self.assertEqual(seen_requests[2].url.path, "/v1/images/generations")
        self.assertEqual(b2["size"], "16:9")
        self.assertNotIn("quality", b2)
        self.assertNotIn("images", b2)

        self.assertEqual(seen_requests[3].url.path, "/v1/images/generations")
        self.assertEqual(b3["size"], "16:9")
        self.assertNotIn("quality", b3)
        self.assertEqual(b3["images"], ["https://cdn.example.test/ref.png"])

        sb_w, sb_h = main.parse_size_pair(b4["size"])
        self.assertTrue(sb_w and sb_h)
        self.assertLessEqual(max(sb_w, sb_h), main.GPT_IMAGE2_MAX_EDGE)
        self.assertLessEqual(sb_w * sb_h, main.GPT_IMAGE2_MAX_PIXELS)
        self.assertEqual(b4["quality"], "max")

    async def test_canvas_put_patch_and_409_preserve_and_clear_deleted_node_tombstones(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            canvas_dir = root / "canvases"
            data_dir = root / "data"
            canvas_dir.mkdir(parents=True)
            data_dir.mkdir(parents=True)
            cid = "tombstone_test_canvas"
            initial_canvas = {
                "id": cid,
                "title": "Tombstone Test",
                "kind": "smart",
                "nodes": [
                    {"id": "n1", "type": "smart-image", "images": []},
                    {"id": "n2", "type": "smart-image", "images": []},
                ],
                "connections": [],
                "viewport": {"x": 0, "y": 0, "scale": 1},
                "logs": [],
                "settings": {},
                "updated_at": 1000,
            }
            (canvas_dir / f"{cid}.json").write_text(json.dumps(initial_canvas), encoding="utf-8")

            with (
                patch.object(main, "CANVAS_DIR", str(canvas_dir)),
                patch.object(main, "DATA_DIR", str(data_dir)),
                patch.object(main.manager, "broadcast_canvas_updated", new=AsyncMock()),
            ):
                async with REAL_ASYNC_CLIENT(transport=httpx.ASGITransport(app=main.app), base_url="http://testserver") as api:
                    # 1) PATCH delete_node_ids=["n1"] records tombstone on disk
                    p_resp = await api.patch(f"/api/canvases/{cid}", json={
                        "delete_node_ids": ["n1"],
                        "base_updated_at": 1000,
                        "client_id": "tab-a",
                    })
                    self.assertEqual(p_resp.status_code, 200)
                    new_ts = p_resp.json()["canvas"]["updated_at"]
                    loaded1 = (await api.get(f"/api/canvases/{cid}")).json()["canvas"]
                    self.assertIn("n1", loaded1.get("deleted_node_ids") or {})
                    self.assertEqual([n["id"] for n in loaded1["nodes"]], ["n2"])

                    # 2) Stale Tab B PUT with old base_updated_at=1000 gets 409 carrying deleted_node_ids["n1"]
                    stale_put = await api.put(f"/api/canvases/{cid}", json={
                        "title": "Tombstone Test",
                        "nodes": [
                            {"id": "n1", "type": "smart-image", "images": []},
                            {"id": "n2", "type": "smart-image", "images": []},
                        ],
                        "connections": [],
                        "base_updated_at": 1000,
                        "client_id": "tab-b",
                    })
                    self.assertEqual(stale_put.status_code, 409)
                    detail_canvas = stale_put.json()["detail"]["canvas"]
                    self.assertIn("n1", detail_canvas.get("deleted_node_ids") or {})

                    # 3) Upsert n1 back (e.g. Undo) clears n1 tombstone
                    restore_resp = await api.patch(f"/api/canvases/{cid}", json={
                        "upsert_nodes": [{"id": "n1", "type": "smart-image", "images": []}],
                        "base_updated_at": new_ts,
                        "client_id": "tab-a",
                    })
                    self.assertEqual(restore_resp.status_code, 200)
                    ts_after_restore = restore_resp.json()["canvas"]["updated_at"]
                    loaded2 = (await api.get(f"/api/canvases/{cid}")).json()["canvas"]
                    self.assertNotIn("n1", loaded2.get("deleted_node_ids") or {})

                    # 4) PUT omitting n2 automatically tombstones n2
                    put_del = await api.put(f"/api/canvases/{cid}", json={
                        "title": "Tombstone Test",
                        "nodes": [{"id": "n1", "type": "smart-image", "images": []}],
                        "connections": [],
                        "base_updated_at": ts_after_restore,
                        "client_id": "tab-a",
                    })
                    self.assertEqual(put_del.status_code, 200)
                    loaded3 = (await api.get(f"/api/canvases/{cid}")).json()["canvas"]
                    self.assertIn("n2", loaded3.get("deleted_node_ids") or {})
                    self.assertEqual([n["id"] for n in loaded3["nodes"]], ["n1"])

    async def test_ws_task_snapshot_sanitizes_large_data_uri_and_comfy_task_broadcasts_ws(self):
        big_b64 = "data:image/png;base64," + ("A" * 70000)
        snap = main._build_ws_canvas_task_snapshot({
            "id": "canvas_img_big",
            "status": "succeeded",
            "result": {"images": ["/assets/output/ok.png", big_b64]},
        })
        self.assertTrue(snap.get("ws_result_truncated"))
        self.assertGreater(int(snap.get("ws_seq") or 0), 0)
        self.assertEqual(snap["result"]["images"][0], "/assets/output/ok.png")
        self.assertEqual(snap["result"]["images"][1], "")

        small_snap = main._build_ws_canvas_task_snapshot({
            "id": "canvas_img_small",
            "status": "succeeded",
            "result": {"images": ["/assets/output/ok2.png"]},
        })
        self.assertFalse(small_snap.get("ws_result_truncated", False))
        self.assertGreater(int(small_snap["ws_seq"]), int(snap["ws_seq"]))

        broadcasts = []

        async def capture_broadcast(payload):
            broadcasts.append((payload.get("task_id"), (payload.get("task") or {}).get("status")))

        task_store = {}
        handles = {}
        payload = main.GenerateRequest(workflow_json="demo.json")
        with (
            patch.object(main, "CANVAS_TASKS", task_store),
            patch.object(main, "_CANVAS_TASK_HANDLES", handles),
            patch.object(main, "generate", return_value={"images": ["/assets/output/comfy_ok.png"]}),
            patch.object(main.manager, "broadcast_canvas_task_updated", side_effect=capture_broadcast),
        ):
            created = await main.create_canvas_comfy_task(payload)
            tid = created["task_id"]
            bg = handles.get(tid)
            self.assertIsNotNone(bg)
            await bg
            self.assertNotIn(tid, handles)

        statuses = [st for t, st in broadcasts if t == tid]
        self.assertEqual(statuses, ["queued", "running", "succeeded"])

    async def test_webp_preview_strong_cache_headers_and_adaptive_prewarm(self):
        import os
        import urllib.parse
        from PIL import Image as PILImage
        with tempfile.TemporaryDirectory() as tmp:
            assets_out = os.path.join(tmp, "assets_output")
            preview_dir = os.path.join(tmp, "previews")
            canvas_dir = os.path.join(tmp, "canvases")
            os.makedirs(assets_out, exist_ok=True)
            os.makedirs(preview_dir, exist_ok=True)
            os.makedirs(canvas_dir, exist_ok=True)
            img1 = os.path.join(assets_out, "single_card.png")
            img2 = os.path.join(assets_out, "multi_a.png")
            img3 = os.path.join(assets_out, "multi_b.png")
            for idx, p in enumerate((img1, img2, img3)):
                PILImage.new("RGB", (1200, 900), (40 + idx * 50, 120, 200)).save(p, format="PNG")

            def fake_resolve(raw_url: str):
                name = os.path.basename(urllib.parse.urlsplit(str(raw_url or "")).path)
                cand = os.path.join(assets_out, name)
                return cand if os.path.isfile(cand) else ""

            fake_canvas = {
                "id": "c_prewarm_1",
                "nodes": [
                    {"id": "n_single", "images": [{"url": "/assets/output/single_card.png"}]},
                    {"id": "n_multi", "images": [{"url": "/assets/output/multi_a.png"}, {"url": "/assets/output/multi_b.png"}]},
                ],
            }
            transport = httpx.ASGITransport(app=main.app)
            with (
                patch.object(main, "MEDIA_PREVIEW_DIR", preview_dir),
                patch.object(main, "output_file_from_url", side_effect=fake_resolve),
                patch.object(main, "load_canvas", return_value=fake_canvas),
            ):
                async with REAL_ASYNC_CLIENT(transport=transport, base_url="http://testserver") as api:
                    # 1) Prewarm defaults to 768 for single-image nodes and 512 for multi-image nodes
                    pw = await api.post("/api/canvases/c_prewarm_1/prewarm-previews?sync=1")
                    self.assertEqual(pw.status_code, 200)
                    self.assertEqual(pw.json()["generated"], 3)
                    single_768_webp, _ = main.media_preview_cache_paths(img1, 768)
                    multi_512_webp, _ = main.media_preview_cache_paths(img2, 512)
                    self.assertTrue(os.path.isfile(single_768_webp))
                    self.assertTrue(os.path.isfile(multi_512_webp))

                    # 2) /api/media-preview serves WebP + immutable strong cache + 304 ETag
                    r1 = await api.get("/api/media-preview", params={"url": "/assets/output/single_card.png", "w": 768})
                    self.assertEqual(r1.status_code, 200)
                    self.assertEqual(r1.headers.get("content-type"), "image/webp")
                    self.assertIn("immutable", r1.headers.get("cache-control", ""))
                    self.assertIn("max-age=31536000", r1.headers.get("cache-control", ""))
                    etag = r1.headers.get("etag")
                    self.assertTrue(etag)
                    r304 = await api.get("/api/media-preview", params={"url": "/assets/output/single_card.png", "w": 768}, headers={"if-none-match": etag})
                    self.assertEqual(r304.status_code, 304)

                    # 3) Versioned static JS gets immutable strong cache; unversioned JS & HTML stay no-cache
                    r_js_v = await api.get("/static/js/smart-canvas.js?v=2026.12.31.2")
                    self.assertEqual(r_js_v.status_code, 200)
                    self.assertIn("immutable", r_js_v.headers.get("cache-control", ""))
                    r_js_plain = await api.get("/static/js/smart-canvas.js")
                    self.assertEqual(r_js_plain.status_code, 200)
                    self.assertIn("no-cache", r_js_plain.headers.get("cache-control", ""))
                    r_html = await api.get("/static/smart-canvas.html")
                    self.assertEqual(r_html.status_code, 200)
                    self.assertIn("no-cache", r_html.headers.get("cache-control", ""))


if __name__ == "__main__":
    unittest.main()

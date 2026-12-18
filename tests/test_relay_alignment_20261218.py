import base64
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import HTTPException
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


REAL_ASYNC_CLIENT = httpx.AsyncClient
DUMMY_MP4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + (b"\x00" * 32)


def make_png_data_url(size=(24, 24), color=(15, 25, 35)):
    img = Image.new("RGB", size, color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


class RelayAlignmentTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.assets = self.root / "assets"
        self.output = self.assets / "output"
        self.preview = self.root / "previews"
        self.canvases = self.root / "canvases"
        self.output.mkdir(parents=True)
        self.canvases.mkdir()
        self.patches = [
            patch.object(main, "ASSETS_DIR", str(self.assets)),
            patch.object(main, "OUTPUT_OUTPUT_DIR", str(self.output)),
            patch.object(main, "OUTPUT_DIR", str(self.output)),
            patch.object(main, "MEDIA_PREVIEW_DIR", str(self.preview)),
            patch.object(main, "CANVAS_DIR", str(self.canvases)),
            patch.object(main.asyncio, "sleep", new=AsyncMock()),
        ]
        for p in self.patches:
            p.start()

        self.grsai = main.normalize_provider({
            "id": "grsai",
            "name": "Grsai API",
            "base_url": "https://grsai.dakka.com.cn",
            "protocol": "openai",
            "image_request_mode": "grsai",
            "video_models": ["happywan", "minimax-h3", "wan-3.0"],
            "enabled": True,
        })
        self.soonstudio = main.normalize_provider({
            "id": "soonstudio",
            "name": "SoonStudio",
            "base_url": "https://api.soonstudio.ai/v1",
            "protocol": "openai",
            "image_request_mode": "openai",
            "enabled": True,
        })

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self.temp.cleanup()

    def test_item1_classify_upstream_model_recognizes_wan3(self):
        self.assertEqual(main.classify_upstream_model("wan-3.0"), "video")
        self.assertEqual(main.classify_upstream_model("wan-3-pro"), "video")

    def test_item2_grsai_fixed_resolution_locks_and_image_params(self):
        self.assertEqual(main.grsai_image_size("2k", "nano-banana-2-cl", "2048x2048"), "1K")
        self.assertEqual(main.grsai_image_size("4k", "nano-banana-2-2k-cl", "4096x4096"), "2K")
        self.assertEqual(main.grsai_image_size("2k", "nano-banana-2-4k-cl", "1024x1024"), "4K")
        self.assertEqual(main.grsai_image_size("1k", "nano-banana-pro-4k-vip", "1024x1024"), "4K")
        self.assertEqual(main.grsai_image_size("2k", "nano-banana-2", "1024x1024"), "2K")

        with patch.object(main, "load_api_providers", return_value=[self.grsai, self.soonstudio]):
            fields_1k = main.build_image_param_fields("api", self.grsai, "nano-banana-2-cl")
            fields_4k = main.build_image_param_fields("api", self.grsai, "nano-banana-2-4k-cl")
            fields_gpt26 = main.build_image_param_fields("api", self.grsai, "gpt-image-2.6")
            fields_sd5 = main.build_image_param_fields("api", self.soonstudio, "seedream-v5-pro")
            fields_sd55 = main.build_image_param_fields("api", self.soonstudio, "seedream-v5.5")
            fields_sb = main.build_image_param_fields("api", self.soonstudio, "gpt-image-2.6-sunburst")

        res_of = lambda fields: [o["value"] for o in next(f for f in fields if f["key"] == "size")["resolutions"]]
        refs_of = lambda fields: next(f for f in fields if f["key"] == "reference_images")["max"]
        self.assertEqual(res_of(fields_1k), ["1k"])
        self.assertEqual(res_of(fields_4k), ["4k"])
        self.assertEqual(res_of(fields_gpt26), ["auto", "1k"])
        self.assertEqual(res_of(fields_sd5), ["1k", "2k"])
        self.assertEqual(res_of(fields_sd55), ["1k", "1.5k", "2k"])
        self.assertEqual(refs_of(fields_sb), 16)

    async def test_item3_explicit_false_toggles_and_grsai_empty_model_default(self):
        # Grsai happywan audio=False & minimax-h3 promptSkill=False
        pl_hw = main.build_grsai_video_payload(main.CanvasVideoRequest(
            prompt="quiet lake",
            provider_id="grsai",
            model="happywan",
            generate_audio=False,
        ), "happywan")
        self.assertIs(pl_hw["audio"], False)

        pl_mm = main.build_grsai_video_payload(main.CanvasVideoRequest(
            prompt="raw prompt",
            provider_id="grsai",
            model="minimax-h3",
            enhance_prompt=False,
            images=[{"url": "https://cdn.example.test/start.png", "role": "first_frame"}],
        ), "minimax-h3")
        self.assertIs(pl_mm["promptSkill"], False)
        self.assertEqual(pl_mm["images"], ["https://cdn.example.test/start.png"])
        self.assertNotIn("firstFrame", pl_mm)
        self.assertNotIn("lastFrame", pl_mm)

        # canvas_video on Grsai with empty model defaults to "happywan" (not veo3-fast)
        seen_bodies = []

        def handler(req: httpx.Request):
            if req.url.path.endswith("/v1/api/generate"):
                seen_bodies.append(json.loads(req.content))
                return httpx.Response(200, json={"id": "grsai-default-1", "status": "succeeded", "results": [{"url": "https://cdn.example.test/v.mp4"}]})
            return httpx.Response(200, content=DUMMY_MP4, headers={"content-type": "video/mp4"})

        with patch.object(main, "load_api_providers", return_value=[self.grsai]), \
             patch.object(main, "provider_env_key_value", return_value="sk-grsai"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            await main.canvas_video(main.CanvasVideoRequest(
                prompt="default grsai model",
                provider_id="grsai",
                model="",
                generate_audio=False,
            ))
        self.assertEqual(seen_bodies[0]["model"], "happywan")
        self.assertIs(seen_bodies[0]["audio"], False)

        # SoonStudio alibaba:happywan@0 explicit settings.audio=False + blank prompt 400 validation
        t_hw = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="silent ocean",
                provider_id="soonstudio",
                model="alibaba:happywan@0",
                generate_audio=False,
            ),
            "alibaba:happywan@0",
            "uuid-hw-mute",
        )
        self.assertEqual(t_hw["settings"], {"audio": False})

        with self.assertRaises(HTTPException) as ctx_blank:
            await main.build_soonstudio_runware_video_task(
                main.CanvasVideoRequest(
                    prompt="   ",
                    provider_id="soonstudio",
                    model="alibaba:happywan@0",
                ),
                "alibaba:happywan@0",
                "uuid-hw-blank",
            )
        self.assertEqual(ctx_blank.exception.status_code, 400)

        # SoonStudio bytedance/seedance-2.5-flash explicit generate_audio=False + 10/5/5 ref limits
        or_payload = await main.build_soonstudio_openrouter_video_payload(
            main.CanvasVideoRequest(
                prompt="multimodal limit test",
                provider_id="soonstudio",
                model="bytedance/seedance-2.5-flash",
                generate_audio=False,
                images=[{"url": f"https://cdn.example.test/i{i}.png"} for i in range(12)],
                videos=[f"https://cdn.example.test/v{i}.mp4" for i in range(7)],
                audios=[f"https://cdn.example.test/a{i}.mp3" for i in range(7)],
            ),
            "bytedance/seedance-2.5-flash",
        )
        self.assertIs(or_payload["generate_audio"], False)
        self.assertEqual(len(or_payload["input_references"]), 20)
        self.assertEqual(sum(1 for x in or_payload["input_references"] if x["type"] == "image_url"), 10)
        self.assertEqual(sum(1 for x in or_payload["input_references"] if x["type"] == "video_url"), 5)
        self.assertEqual(sum(1 for x in or_payload["input_references"] if x["type"] == "audio_url"), 5)

    async def test_item4_soonstudio_nb3_pixel_size_json_edits_and_error_log(self):
        self.assertEqual(main.soonstudio_nano_banana_3_pixel_size("1:1", "1K"), "1024x1024")
        self.assertEqual(main.soonstudio_nano_banana_3_pixel_size("16:9", "2K"), "2752x1536")
        self.assertEqual(main.soonstudio_nano_banana_3_pixel_size("9:16", "4K"), "3072x5504")
        self.assertEqual(main.soonstudio_nano_banana_3_pixel_size("21:9", "8K"), "12672x5376")

        with patch.object(main, "get_api_provider", return_value=self.soonstudio):
            with self.assertRaises(HTTPException) as ctx_over:
                await main.generate_ai_image(
                    "too many", "1024x1024", "auto", "gemini-nano-banana-3",
                    [{"url": f"https://cdn.example.test/{i}.png"} for i in range(15)],
                    "soonstudio",
                )
            self.assertEqual(ctx_over.exception.status_code, 400)

            with self.assertRaises(HTTPException) as ctx_mask:
                await main.generate_ai_image(
                    "mask", "1024x1024", "auto", "gemini-nano-banana-3",
                    [{"url": "https://cdn.example.test/m.png", "role": "mask"}],
                    "soonstudio",
                )
            self.assertEqual(ctx_mask.exception.status_code, 400)

        calls = []

        def err_handler(req: httpx.Request):
            calls.append(req)
            return httpx.Response(400, json={"error": {"message": "bad edit payload"}})

        with patch.object(main, "get_api_provider", return_value=self.soonstudio), \
             patch.object(main, "provider_env_key_value", return_value="sk-soon"), \
             patch.object(main.LOG, "warning") as warn_mock, \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(err_handler), **kw)):
            with self.assertRaises(httpx.HTTPStatusError):
                await main.generate_ai_image(
                    "edit", "auto", "auto", "gemini-nano-banana-3",
                    [{"url": "https://cdn.example.test/1.png"}],
                    "soonstudio", aspect_ratio="16:9", resolution="2k",
                )
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].url.path, "/v1/images/edits")
        self.assertEqual(calls[0].headers.get("content-type"), "application/json")
        warn_mock.assert_called()

    async def test_item5_seedream_v55_enum_mode_and_png_output_format(self):
        requests_seen = []

        def handler(req: httpx.Request):
            requests_seen.append(req)
            return httpx.Response(200, json={"data": [{"url": "https://cdn.example.test/sd55.png"}]})

        with patch.object(main, "get_api_provider", return_value=self.soonstudio), \
             patch.object(main, "provider_env_key_value", return_value="sk-soon"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            await main.generate_ai_image(
                "sd55 t2i", "4096x4096", "auto", "seedream-v5.5", [], "soonstudio",
                resolution="4k", output_format="png",
            )
            await main.generate_ai_image(
                "sd55 i2i", "1536x1536", "auto", "seedream-v5.5",
                [{"url": "https://cdn.example.test/ref.png"}], "soonstudio",
                resolution="1.5k", output_format="",
            )

        b0 = json.loads(requests_seen[0].content)
        b1 = json.loads(requests_seen[1].content)
        self.assertEqual(b0["resolution"], "2k")
        self.assertEqual(b0["mode"], "text-to-image")
        self.assertEqual(b0["outputFormat"], "png")
        self.assertEqual(b1["resolution"], "1.5k")
        self.assertEqual(b1["mode"], "image-to-image")
        self.assertEqual(b1["outputFormat"], "jpeg")

    async def test_item6_gpt2_bounds_grsai_quality_sunburst_limit_and_gpt26_public_url(self):
        cases = ["1000x1000", "512x512", "3000x500", "100x4000", "4096x4096", "3840x1264", "1024x1024"]
        for raw in cases:
            out = main.normalize_gpt_image_2_size(raw)
            w, h = main.parse_size_pair(out)
            self.assertEqual(w % 16, 0, f"{raw} -> {out}")
            self.assertEqual(h % 16, 0, f"{raw} -> {out}")
            self.assertLessEqual(max(w, h), main.GPT_IMAGE2_MAX_EDGE, f"{raw} -> {out}")
            self.assertLessEqual(w * h, main.GPT_IMAGE2_MAX_PIXELS, f"{raw} -> {out}")
            self.assertGreaterEqual(w * h, main.GPT_IMAGE2_MIN_PIXELS, f"{raw} -> {out}")
            self.assertLessEqual(max(w, h), 3 * min(w, h), f"{raw} -> {out}")
        self.assertEqual(main.normalize_gpt_image_2_size("1024x1024"), "1024x1024")
        self.assertEqual(main.normalize_gpt_image_2_size("2048x1152"), "2048x1152")
        self.assertEqual(main.normalize_gpt_image_2_size("3840x2160"), "3840x2160")

        # Grsai quality whitelist: only gpt-image-2.5-sunburst allows xhigh/max
        grsai_bodies = []

        def grsai_handler(req: httpx.Request):
            grsai_bodies.append(json.loads(req.content))
            return httpx.Response(200, json={"id": "g-q", "status": "succeeded", "results": [{"url": "https://cdn.example.test/ok.png"}]})

        with patch.object(main, "get_api_provider", return_value=self.grsai), \
             patch.object(main, "provider_env_key_value", return_value="sk-grsai"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(grsai_handler), **kw)):
            for mdl in ("gpt-image-2.5-sunburst", "gpt-image-2-vip", "gpt-image-2.5-flare", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst"):
                await main.generate_ai_image("q", "1000x1000", "max", mdl, [], "grsai")

        self.assertEqual(grsai_bodies[0]["quality"], "max")
        self.assertEqual(grsai_bodies[0]["aspectRatio"], "992x992")
        for b in grsai_bodies[1:]:
            self.assertEqual(b["quality"], "high")

        # SoonStudio gpt-image-2.6-sunburst: 17 refs -> 400; 16 refs -> ok
        with patch.object(main, "get_api_provider", return_value=self.soonstudio):
            with self.assertRaises(HTTPException) as ctx_17:
                await main.generate_ai_image(
                    "too many", "1024x1024", "high", "gpt-image-2.6-sunburst",
                    [{"url": f"https://cdn.example.test/{i}.png"} for i in range(17)],
                    "soonstudio",
                )
            self.assertEqual(ctx_17.exception.status_code, 400)

        # SoonStudio gpt-image-2.6: private cloud HTTPS upload when configured, fallback to data URI when unconfigured or failing, + background
        local_img = self.output / "local_ref.png"
        Image.new("RGB", (32, 32), (80, 90, 100)).save(local_img, format="PNG")
        soon_bodies = []

        def soon_handler(req: httpx.Request):
            soon_bodies.append(json.loads(req.content))
            return httpx.Response(200, json={"data": [{"url": "https://cdn.example.test/g26.png"}]})

        with patch.object(main, "get_api_provider", return_value=self.soonstudio), \
             patch.object(main, "provider_env_key_value", return_value="sk-soon"), \
             patch.object(main, "_private_cloud_upload_url", return_value="https://r2.example.test/upload"), \
             patch.object(main, "upload_local_video_to_cloud", new=AsyncMock(return_value={"url": "https://pub.example.test/local_ref.png"})), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(soon_handler), **kw)):
            await main.generate_ai_image(
                "transparent sticker", "1024x1024", "auto", "gpt-image-2.6",
                [{"url": "/output/local_ref.png"}],
                "soonstudio", background="transparent",
            )
        self.assertEqual(soon_bodies[0]["images"], ["https://pub.example.test/local_ref.png"])
        self.assertEqual(soon_bodies[0]["background"], "transparent")

        with patch.object(main, "get_api_provider", return_value=self.soonstudio), \
             patch.object(main, "provider_env_key_value", return_value="sk-soon"), \
             patch.object(main, "_private_cloud_upload_url", return_value="https://r2.example.test/upload"), \
             patch.object(main, "upload_local_video_to_cloud", new=AsyncMock(side_effect=HTTPException(status_code=502, detail="upload down"))), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(soon_handler), **kw)):
            await main.generate_ai_image(
                "fallback sticker", "1024x1024", "auto", "gpt-image-2.6",
                [{"url": "/output/local_ref.png"}],
                "soonstudio", background="invalid_bg",
            )
        self.assertTrue(soon_bodies[1]["images"][0].startswith("data:image/"))
        self.assertNotIn("background", soon_bodies[1])

    async def test_item7_kling_10_ref_cap_and_kling40_v1_videos_route_and_recovery(self):
        # Runware Kling 4.0 & 4.0-flash cap referenceImages at 10 (not 50)
        for mdl in ("klingai:kling-video@4.0", "klingai:kling-video@4.0-flash"):
            t = await main.build_soonstudio_runware_video_task(
                main.CanvasVideoRequest(
                    prompt="multi ref clip",
                    provider_id="soonstudio",
                    model=mdl,
                    multimodal=True,
                    images=[{"url": f"https://cdn.example.test/{i}.png"} for i in range(15)],
                ),
                mdl,
                f"uuid-{mdl}",
            )
            self.assertEqual(len(t["inputs"]["referenceImages"]), 10)

        # Non-Runware kling-4.0 routes to POST /v1/videos with ratio & GET /v1/videos/{task_id}
        self.assertEqual(main.resolve_soonstudio_video_route(self.soonstudio, "kling-4.0"), "v1_videos")
        calls = []

        def handler(req: httpx.Request):
            body = json.loads(req.content) if req.content else None
            calls.append((req.method, str(req.url), body))
            if req.method == "POST" and req.url.path == "/v1/videos":
                return httpx.Response(200, json={"task_id": "v1-kl-99", "status": "queued"})
            if req.method == "GET" and req.url.path == "/v1/videos/v1-kl-99":
                return httpx.Response(200, json={"status": "succeeded", "video_url": "https://cdn.example.test/kl40.mp4"})
            if req.url.host == "cdn.example.test":
                return httpx.Response(200, content=DUMMY_MP4, headers={"content-type": "video/mp4"})
            raise AssertionError(f"Unexpected call {req.method} {req.url}")

        with patch.object(main, "get_api_provider", return_value=self.soonstudio), \
             patch.object(main, "provider_env_key_value", return_value="sk-soon"), \
             patch.object(main, "_UPSTREAM_TASK_META", {}), \
             patch.object(main, "CANVAS_TASKS", {}), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            out = await main.generate_soonstudio_video(
                main.CanvasVideoRequest(
                    prompt="kling 4.0 non runware",
                    provider_id="soonstudio",
                    model="kling-4.0",
                    aspect_ratio="16:9",
                    duration=8,
                ),
                self.soonstudio,
                "kling-4.0",
            )
            self.assertEqual(out["task_id"], "v1-kl-99")
            self.assertTrue(out["videos"][0].startswith("/assets/output/soon_v1_"))

            rec = await main.query_video_task(main.ImageTaskQueryRequest(
                provider_id="soonstudio",
                task_id="v1-kl-99",
                model="kling-4.0",
            ))
            self.assertEqual(rec["status"], "succeeded")

        submit_call = calls[0]
        self.assertTrue(submit_call[1].endswith("/v1/videos"))
        self.assertEqual(submit_call[2]["ratio"], "16:9")
        self.assertNotIn("aspect_ratio", submit_call[2])
        self.assertIn("/v1/videos/v1-kl-99", calls[1][1])


if __name__ == "__main__":
    unittest.main()

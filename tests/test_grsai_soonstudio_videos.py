import asyncio
import base64
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import HTTPException
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


REAL_ASYNC_CLIENT = httpx.AsyncClient
DUMMY_MP4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + (b"\x00" * 64)


def make_png_data_url(size=(24, 24), color=(110, 170, 230, 255)):
    img = Image.new("RGBA", size, color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


async def fast_sleep(*args, **kwargs):
    return None


class GrsaiAndSoonStudioVideoTests(unittest.IsolatedAsyncioTestCase):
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
            patch.object(main, "MEDIA_PREVIEW_DIR", str(self.preview)),
            patch.object(main, "CANVAS_DIR", str(self.canvases)),
            patch.object(main.asyncio, "sleep", side_effect=fast_sleep),
        ]
        for p in self.patches:
            p.start()

        self.grsai = main.normalize_provider({
            "id": "grsai",
            "name": "Grsai API",
            "base_url": "https://grsai.dakka.com.cn",
            "image_generation_endpoint": "/v1/api/generate",
            "protocol": "grsai",
            "image_request_mode": "grsai",
            "video_models": ["happywan", "minimax-h3"],
            "enabled": True,
        })
        self.soonstudio = main.normalize_provider({
            "id": "soonstudio",
            "name": "SoonStudio",
            "base_url": "https://api.soonstudio.ai/v1",
            "protocol": "openai",
            "image_request_mode": "openai",
            "video_models": [
                "klingai:kling-video@4.5-preview",
                "alibaba:happywan@0",
                "bytedance/seedance-2.5-flash",
            ],
            "model_names": {
                "klingai:kling-video@4.5-preview": "Kling 4.5 Preview",
                "alibaba:happywan@0": "HappyWan",
                "bytedance/seedance-2.5-flash": "Seedance 2.5 Flash",
            },
            "enabled": True,
        })

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self.temp.cleanup()

    def test_api_providers_json_and_load_api_providers_preserve_new_video_models(self):
        providers_path = self.root / "api_providers.json"
        fixture = [
            {
                "id": "grsai",
                "name": "Grsai API",
                "base_url": "https://grsai.dakka.com.cn",
                "protocol": "grsai",
                "image_request_mode": "grsai",
                "video_models": ["happywan", "minimax-h3"],
                "enabled": True,
            },
            {
                "id": "soonstudio",
                "name": "SoonStudio",
                "base_url": "https://api.soonstudio.ai/v1",
                "protocol": "openai",
                "image_request_mode": "openai",
                "video_models": [
                    "klingai:kling-video@4.5-preview",
                    "alibaba:happywan@0",
                    "bytedance/seedance-2.5-flash",
                ],
                "model_names": {
                    "klingai:kling-video@4.5-preview": "Kling 4.5 Preview",
                    "alibaba:happywan@0": "HappyWan",
                    "bytedance/seedance-2.5-flash": "Seedance 2.5 Flash",
                },
                "enabled": True,
            },
        ]
        providers_path.write_text(json.dumps(fixture, ensure_ascii=False), encoding="utf-8")

        with patch.object(main, "API_PROVIDERS_FILE", str(providers_path)):
            loaded = {p["id"]: p for p in main.load_api_providers()}
        self.assertEqual(loaded["grsai"]["video_models"], ["happywan", "minimax-h3"])
        self.assertEqual(
            loaded["soonstudio"]["video_models"],
            [
                "klingai:kling-video@4.5-preview",
                "alibaba:happywan@0",
                "bytedance/seedance-2.5-flash",
            ],
        )
        self.assertEqual(
            loaded["soonstudio"]["model_names"],
            {
                "klingai:kling-video@4.5-preview": "Kling 4.5 Preview",
                "alibaba:happywan@0": "HappyWan",
                "bytedance/seedance-2.5-flash": "Seedance 2.5 Flash",
            },
        )

    def test_grsai_video_helpers_and_payload_constraints(self):
        # minimax-h3: aspect ratio portrait vs landscape, 720p->768p, 1080p clamped to 10s
        self.assertEqual(main.grsai_video_aspect_ratio("9:16", "minimax-h3"), "portrait")
        self.assertEqual(main.grsai_video_aspect_ratio("3:4", "minimax-h3"), "portrait")
        self.assertEqual(main.grsai_video_aspect_ratio("16:9", "minimax-h3"), "landscape")
        self.assertEqual(main.grsai_video_resolution("", "minimax-h3"), "768p")
        self.assertEqual(main.grsai_video_resolution("720p", "minimax-h3"), "768p")
        self.assertEqual(main.grsai_video_resolution("1080p", "minimax-h3"), "1080p")
        self.assertEqual(main.grsai_video_duration(15, "1080p", "minimax-h3"), 10)
        self.assertEqual(main.grsai_video_duration(20, "768p", "minimax-h3"), 15)

        img_a = "https://cdn.example.test/first.png"
        img_b = "https://cdn.example.test/last.png"
        # First + last frame with explicit roles and NO audio => uses firstFrame/lastFrame and excludes images/audios
        pl_fl = main.build_grsai_video_payload(main.CanvasVideoRequest(
            prompt="camera push in",
            provider_id="grsai",
            model="minimax-h3",
            aspect_ratio="9:16",
            resolution="1080p",
            duration=15,
            enhance_prompt=True,
            images=[{"url": img_a, "role": "first_frame"}, {"url": img_b, "role": "last_frame"}],
        ), "minimax-h3")
        self.assertEqual(pl_fl["aspectRatio"], "portrait")
        self.assertEqual(pl_fl["resolution"], "1080p")
        self.assertEqual(pl_fl["duration"], 10)
        self.assertTrue(pl_fl["promptSkill"])
        self.assertEqual(pl_fl["firstFrame"], img_a)
        self.assertEqual(pl_fl["lastFrame"], img_b)
        self.assertNotIn("images", pl_fl)
        self.assertNotIn("audios", pl_fl)

        # Only first_frame (missing last_frame) => falls back to images (no partial firstFrame)
        pl_only_first = main.build_grsai_video_payload(main.CanvasVideoRequest(
            prompt="only start frame",
            provider_id="grsai",
            model="minimax-h3",
            images=[{"url": img_a, "role": "first_frame"}],
        ), "minimax-h3")
        self.assertEqual(pl_only_first["images"], [img_a])
        self.assertNotIn("firstFrame", pl_only_first)
        self.assertNotIn("lastFrame", pl_only_first)

        # With audio => switches to images + audios (cannot mix firstFrame/lastFrame)
        pl_ref = main.build_grsai_video_payload(main.CanvasVideoRequest(
            prompt="dancing character",
            provider_id="grsai",
            model="minimax-h3",
            images=[{"url": img_a, "role": "first_frame"}, {"url": img_b, "role": "last_frame"}],
            audios=["https://cdn.example.test/bgm.mp3"],
        ), "minimax-h3")
        self.assertEqual(pl_ref["images"], [img_a, img_b])
        self.assertEqual(pl_ref["audios"], ["https://cdn.example.test/bgm.mp3"])
        self.assertNotIn("firstFrame", pl_ref)
        self.assertNotIn("lastFrame", pl_ref)

        # happywan: adaptive AR, 768p->720p, duration 2..45s, videos list of {"url": ...}
        self.assertEqual(main.grsai_video_aspect_ratio("", "happywan"), "adaptive")
        self.assertEqual(main.grsai_video_aspect_ratio("9:21", "happywan"), "9:16")
        self.assertEqual(main.grsai_video_resolution("768p", "happywan"), "720p")
        self.assertEqual(main.grsai_video_duration(1, "720p", "happywan"), 2)
        self.assertEqual(main.grsai_video_duration(60, "1080p", "happywan"), 45)

        pl_hw_fl = main.build_grsai_video_payload(main.CanvasVideoRequest(
            prompt="happywan keyframe",
            provider_id="grsai",
            model="happywan",
            images=[{"url": img_a, "role": "first_frame"}, {"url": img_b, "role": "last_frame"}],
        ), "happywan")
        self.assertEqual(pl_hw_fl["firstFrame"], img_a)
        self.assertEqual(pl_hw_fl["lastFrame"], img_b)
        self.assertNotIn("images", pl_hw_fl)

        pl_hw = main.build_grsai_video_payload(main.CanvasVideoRequest(
            prompt="cinematic pan",
            provider_id="grsai",
            model="happywan",
            aspect_ratio="",
            duration=40,
            resolution="1080p",
            generate_audio=True,
            images=[{"url": f"https://cdn.example.test/i{i}.png"} for i in range(12)],
            audios=[f"https://cdn.example.test/a{i}.mp3" for i in range(12)],
            videos=[f"https://cdn.example.test/v{i}.mp4" for i in range(12)],
        ), "happywan")
        self.assertEqual(pl_hw["aspectRatio"], "adaptive")
        self.assertEqual(pl_hw["resolution"], "1080p")
        self.assertEqual(pl_hw["duration"], 40)
        self.assertTrue(pl_hw["audio"])
        self.assertEqual(len(pl_hw["images"]), 12)
        self.assertEqual(len(pl_hw["audios"]), 10)
        self.assertEqual(len(pl_hw["videos"]), 10)
        self.assertEqual(pl_hw["videos"][0], {"url": "https://cdn.example.test/v0.mp4"})
        self.assertNotIn("firstFrame", pl_hw)

    async def test_grsai_minimax_h3_and_happywan_end_to_end_dispatch_and_errors(self):
        calls = []
        poll_count = {"n": 0}

        def handler(request: httpx.Request) -> httpx.Response:
            body_bytes = request.content or b""
            body = json.loads(body_bytes.decode("utf-8")) if body_bytes else None
            calls.append((request.method, str(request.url), dict(request.headers), body))

            if request.url.path.endswith("/v1/api/generate"):
                if body and body.get("prompt") == "trigger-violation":
                    return httpx.Response(400, json={
                        "id": "grsai-err-1",
                        "status": "violation",
                        "error": "content moderation violation",
                    })
                if body and body.get("prompt") == "wrapped-response":
                    return httpx.Response(200, json={"code": 0, "data": {"id": "grsai-job-wrapped"}})
                return httpx.Response(200, json={"id": "grsai-job-1", "status": "running"})

            if request.url.path.endswith("/v1/api/result"):
                poll_count["n"] += 1
                job_id = request.url.params.get("id", "grsai-job-1")
                if poll_count["n"] == 1:
                    return httpx.Response(200, json={"id": job_id, "status": "running", "progress": 30})
                return httpx.Response(200, json={
                    "id": job_id,
                    "status": "succeeded",
                    "results": [{"url": "https://cdn.example.test/grsai_video.mp4"}],
                })

            if request.url.host == "cdn.example.test" and request.url.path.endswith(".mp4"):
                return httpx.Response(200, content=DUMMY_MP4, headers={"content-type": "video/mp4"})

            raise AssertionError(f"Unexpected HTTP call: {request.method} {request.url}")

        with patch.object(main, "load_api_providers", return_value=[self.grsai, self.soonstudio]), \
             patch.object(main, "provider_env_key_value", return_value="sk-grsai-test"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            # 1) canvas_video dispatch -> minimax-h3 with explicit first/last frame roles
            res1 = await main.canvas_video(main.CanvasVideoRequest(
                prompt="neon rain cyberpunk alley",
                provider_id="grsai",
                model="minimax-h3",
                aspect_ratio="9:16",
                resolution="1080p",
                duration=12,
                images=[
                    {"url": make_png_data_url(), "role": "first_frame"},
                    {"url": make_png_data_url(), "role": "last_frame"},
                ],
            ))
            self.assertEqual(res1["task_id"], "grsai-job-1")
            self.assertTrue(len(res1["videos"]) == 1)
            self.assertTrue(res1["videos"][0].startswith("/assets/output/grsai_video_"))
            saved_path = self.output / Path(res1["videos"][0]).name
            self.assertTrue(saved_path.exists())
            self.assertEqual(saved_path.read_bytes(), DUMMY_MP4)

            gen_call = [c for c in calls if c[1].endswith("/v1/api/generate")][-1]
            self.assertEqual(gen_call[2].get("authorization"), "Bearer sk-grsai-test")
            self.assertEqual(gen_call[3]["model"], "minimax-h3")
            self.assertEqual(gen_call[3]["aspectRatio"], "portrait")
            self.assertEqual(gen_call[3]["duration"], 10)
            self.assertIn("firstFrame", gen_call[3])
            self.assertIn("lastFrame", gen_call[3])

            result_calls = [c for c in calls if "/v1/api/result" in c[1]]
            self.assertEqual(len(result_calls), 2)
            self.assertIn("id=grsai-job-1", result_calls[-1][1])

            # 2) canvas_video dispatch -> happywan with 42s duration
            poll_count["n"] = 0
            res2 = await main.canvas_video(main.CanvasVideoRequest(
                prompt="ocean aerial sweep",
                provider_id="grsai",
                model="happywan",
                duration=42,
                resolution="720p",
                generate_audio=True,
                videos=["https://cdn.example.test/ref_clip.mp4"],
            ))
            self.assertEqual(res2["task_id"], "grsai-job-1")
            gen_call_hw = [c for c in calls if c[1].endswith("/v1/api/generate")][-1]
            self.assertEqual(gen_call_hw[3]["model"], "happywan")
            self.assertEqual(gen_call_hw[3]["aspectRatio"], "16:9")
            self.assertEqual(gen_call_hw[3]["duration"], 42)
            self.assertEqual(gen_call_hw[3]["videos"], [{"url": "https://cdn.example.test/ref_clip.mp4"}])

            # 3) Wrapped {"code": 0, "data": {"id": ...}} fallback still works
            poll_count["n"] = 0
            res_wrapped = await main.canvas_video(main.CanvasVideoRequest(
                prompt="wrapped-response",
                provider_id="grsai",
                model="happywan",
            ))
            self.assertEqual(res_wrapped["task_id"], "grsai-job-wrapped")

            # 4) HTTP 400 violation maps to HTTPException(status_code=502)
            with self.assertRaises(HTTPException) as ctx:
                await main.canvas_video(main.CanvasVideoRequest(
                    prompt="trigger-violation",
                    provider_id="grsai",
                    model="happywan",
                ))
            self.assertEqual(ctx.exception.status_code, 502)
            self.assertIn("violation", str(ctx.exception.detail))

    async def test_soonstudio_runware_task_builders(self):
        # 1) Kling 4.5 Preview: T2V ALWAYS uses width/height (NO resolution), including 480p and 1080p
        t_kling_480 = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="fast camera orbit",
                provider_id="soonstudio",
                model="klingai:kling-video@4.5-preview",
                resolution="480p",
                aspect_ratio="16:9",
                duration=50,
            ),
            "klingai:kling-video@4.5-preview",
            "uuid-kling-480",
        )
        self.assertEqual(t_kling_480["taskType"], "videoInference")
        self.assertEqual(t_kling_480["taskUUID"], "uuid-kling-480")
        self.assertEqual(t_kling_480["model"], "klingai:kling-video@4.5-preview")
        self.assertEqual(t_kling_480["duration"], 45)
        self.assertEqual((t_kling_480["width"], t_kling_480["height"]), (848, 480))
        self.assertNotIn("resolution", t_kling_480)

        t_kling_1080 = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="studio shot",
                provider_id="soonstudio",
                model="klingai:kling-video@4.5-preview",
                resolution="1080p",
                aspect_ratio="9:16",
                duration=1,
            ),
            "klingai:kling-video@4.5-preview",
            "uuid-kling-1080",
        )
        self.assertEqual(t_kling_1080["duration"], 3)
        self.assertNotIn("resolution", t_kling_1080)
        self.assertEqual((t_kling_1080["width"], t_kling_1080["height"]), (1072, 1888))

        # Kling I2V with frameImages (even without explicit roles) => resolution only, no width/height
        t_kling_i2v = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="animate product",
                provider_id="soonstudio",
                model="klingai:kling-video@4.5-preview",
                resolution="1080p",
                aspect_ratio="16:9",
                images=[{"url": "https://cdn.example.test/start.png"}, {"url": "https://cdn.example.test/end.png"}],
            ),
            "klingai:kling-video@4.5-preview",
            "uuid-kling-i2v",
        )
        self.assertEqual(t_kling_i2v["resolution"], "1080p")
        self.assertNotIn("width", t_kling_i2v)
        self.assertNotIn("height", t_kling_i2v)
        self.assertEqual(
            t_kling_i2v["inputs"]["frameImages"],
            [
                {"image": "https://cdn.example.test/start.png", "frame": "first"},
                {"image": "https://cdn.example.test/end.png", "frame": "last"},
            ],
        )

        # 2) HappyWan (alibaba:happywan@0): exact OpenAPI dimensions & default 720p
        t_hw_480 = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="draft preview",
                provider_id="soonstudio",
                model="alibaba:happywan@0",
                resolution="480p",
                aspect_ratio="16:9",
                duration=8,
            ),
            "alibaba:happywan@0",
            "uuid-hw-480",
        )
        self.assertEqual((t_hw_480["width"], t_hw_480["height"]), (854, 480))
        self.assertNotIn("resolution", t_hw_480)

        t_hw_720_43 = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="classic frame",
                provider_id="soonstudio",
                model="alibaba:happywan@0",
                resolution="720p",
                aspect_ratio="4:3",
                duration=12,
            ),
            "alibaba:happywan@0",
            "uuid-hw-720-43",
        )
        self.assertEqual((t_hw_720_43["width"], t_hw_720_43["height"]), (1112, 834))
        self.assertNotIn("resolution", t_hw_720_43)

        t_hw_1080_sq = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="square showcase",
                provider_id="soonstudio",
                model="alibaba:happywan@0",
                resolution="1080p",
                aspect_ratio="1:1",
                duration=6,
            ),
            "alibaba:happywan@0",
            "uuid-hw-1080-sq",
        )
        self.assertEqual((t_hw_1080_sq["width"], t_hw_1080_sq["height"]), (1440, 1440))
        self.assertNotIn("resolution", t_hw_1080_sq)

        # Default empty resolution => 720p
        t_hw_default = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="adaptive default",
                provider_id="soonstudio",
                model="alibaba:happywan@0",
                resolution="",
                aspect_ratio="adaptive",
            ),
            "alibaba:happywan@0",
            "uuid-hw-default",
        )
        self.assertEqual(t_hw_default["resolution"], "720p")
        self.assertNotIn("width", t_hw_default)

        # HappyWan Ref2V (images+videos+audios, default empty res -> 720p) => referenceImages/Videos/Audios, NO frameImages
        t_hw_ref = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="sync audio clip",
                provider_id="soonstudio",
                model="alibaba:happywan@0",
                resolution="",
                duration=18,
                generate_audio=True,
                images=[{"url": "https://cdn.example.test/ref1.png"}],
                videos=["https://cdn.example.test/ref1.mp4"],
                audios=["https://cdn.example.test/ref1.mp3"],
            ),
            "alibaba:happywan@0",
            "uuid-hw-ref",
        )
        self.assertEqual(t_hw_ref["settings"], {"audio": True})
        self.assertEqual(t_hw_ref["resolution"], "720p")
        self.assertNotIn("width", t_hw_ref)
        self.assertIn("referenceImages", t_hw_ref["inputs"])
        self.assertIn("referenceVideos", t_hw_ref["inputs"])
        self.assertIn("referenceAudios", t_hw_ref["inputs"])
        self.assertNotIn("frameImages", t_hw_ref["inputs"])

        # HappyWan first/last frame mode (explicit roles, no videos/audios) => frameImages, NO referenceImages
        t_hw_fl = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="first to last morph",
                provider_id="soonstudio",
                model="alibaba:happywan@0",
                resolution="720p",
                images=[
                    {"url": "https://cdn.example.test/f1.png", "role": "first_frame"},
                    {"url": "https://cdn.example.test/f2.png", "role": "last_frame"},
                ],
            ),
            "alibaba:happywan@0",
            "uuid-hw-fl",
        )
        self.assertEqual(
            t_hw_fl["inputs"]["frameImages"],
            [
                {"image": "https://cdn.example.test/f1.png", "frame": "first"},
                {"image": "https://cdn.example.test/f2.png", "frame": "last"},
            ],
        )
        self.assertNotIn("referenceImages", t_hw_fl["inputs"])
        self.assertEqual(t_hw_fl["resolution"], "720p")
        self.assertNotIn("width", t_hw_fl)

    async def test_soonstudio_runware_and_openrouter_end_to_end_dispatch(self):
        calls = []

        def handler(request: httpx.Request) -> httpx.Response:
            body_bytes = request.content or b""
            body = json.loads(body_bytes.decode("utf-8")) if body_bytes else None
            calls.append((request.method, str(request.url), dict(request.headers), body))

            # Runware submit & poll (returns real Runware data[] + status="success" + videoURL)
            if request.url.path == "/runware/v1" and request.method == "POST":
                task_uuid = body[0]["taskUUID"]
                return httpx.Response(200, json={
                    "task_uuid": task_uuid,
                    "status": "queued",
                    "status_url": f"https://api.soonstudio.ai/runware/requests/{task_uuid}",
                })

            if request.url.path.startswith("/runware/requests/") and request.method == "GET":
                task_uuid = request.url.path.rsplit("/", 1)[-1]
                return httpx.Response(200, json={
                    "data": [{
                        "taskType": "videoInference",
                        "taskUUID": task_uuid,
                        "status": "success",
                        "videoURL": "https://cdn.example.test/soon_rw_out.mp4",
                    }]
                })

            # OpenRouter submit, poll, and download
            if request.url.path == "/openrouter/v1/videos" and request.method == "POST":
                job_id = "or-job-fl" if (body and "frame_images" in body) else "or-job-42"
                return httpx.Response(200, json={
                    "id": job_id,
                    "status": "queued",
                    "polling_url": f"https://api.soonstudio.ai/openrouter/v1/videos/{job_id}",
                })

            if request.url.path == "/openrouter/v1/videos/or-job-42" and request.method == "GET":
                return httpx.Response(200, json={
                    "id": "or-job-42",
                    "status": "completed",
                })

            if request.url.path == "/openrouter/v1/videos/or-job-42/content" and request.method == "GET":
                self.assertEqual(request.headers.get("authorization"), "Bearer sk-soon-test")
                self.assertEqual(request.headers.get("x-studio-channel-group"), "openrouter")
                return httpx.Response(200, content=DUMMY_MP4, headers={"content-type": "video/mp4"})

            if request.url.path == "/openrouter/v1/videos/or-job-fl" and request.method == "GET":
                return httpx.Response(200, json={
                    "id": "or-job-fl",
                    "status": "completed",
                    "videos": [{"url": "https://cdn.example.test/seedance_cdn.mp4"}],
                })

            if request.url.host == "cdn.example.test" and request.url.path.endswith(".mp4"):
                return httpx.Response(200, content=DUMMY_MP4, headers={"content-type": "video/mp4"})

            raise AssertionError(f"Unexpected HTTP call: {request.method} {request.url}")

        with patch.object(main, "load_api_providers", return_value=[self.grsai, self.soonstudio]), \
             patch.object(main, "provider_env_key_value", return_value="sk-soon-test"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            # 1) SoonStudio Runware: alibaba:happywan@0
            res_rw = await main.canvas_video(main.CanvasVideoRequest(
                prompt="happywan coastal drone shot",
                provider_id="soonstudio",
                model="alibaba:happywan@0",
                resolution="1080p",
                aspect_ratio="16:9",
                duration=20,
                generate_audio=True,
            ))
            self.assertEqual(len(res_rw["videos"]), 1)
            self.assertTrue(res_rw["videos"][0].startswith("/assets/output/soon_rw_"))
            self.assertEqual((self.output / Path(res_rw["videos"][0]).name).read_bytes(), DUMMY_MP4)

            rw_post = [c for c in calls if c[1].endswith("/runware/v1")][-1]
            self.assertEqual(rw_post[2].get("authorization"), "Bearer sk-soon-test")
            self.assertEqual(rw_post[2].get("x-studio-channel-group"), "runware")
            self.assertEqual(rw_post[2].get("x-studio-request-model"), "runware/*")
            self.assertIsInstance(rw_post[3], list)
            self.assertEqual(rw_post[3][0]["model"], "alibaba:happywan@0")
            self.assertEqual((rw_post[3][0]["width"], rw_post[3][0]["height"]), (1920, 1080))
            self.assertNotIn("resolution", rw_post[3][0])

            # 2) SoonStudio OpenRouter: multimodal (images + video + audio) -> input_references ONLY, NO frame_images, /content authenticated
            res_or = await main.canvas_video(main.CanvasVideoRequest(
                prompt="seedance neon product turntable",
                provider_id="soonstudio",
                model="bytedance/seedance-2.5-flash",
                resolution="1080p",
                aspect_ratio="16:9",
                duration=35,
                generate_audio=True,
                images=[{"url": make_png_data_url()}, {"url": "https://cdn.example.test/ref.png"}],
                videos=["https://cdn.example.test/ref.mp4"],
                audios=["https://cdn.example.test/ref.mp3"],
            ))
            self.assertEqual(res_or["task_id"], "or-job-42")
            self.assertEqual(len(res_or["videos"]), 1)
            self.assertTrue(res_or["videos"][0].startswith("/assets/output/soon_or_"))
            self.assertEqual((self.output / Path(res_or["videos"][0]).name).read_bytes(), DUMMY_MP4)

            or_post = [c for c in calls if c[1].endswith("/openrouter/v1/videos") and c[0] == "POST"][-1]
            self.assertEqual(or_post[2].get("authorization"), "Bearer sk-soon-test")
            self.assertEqual(or_post[2].get("x-studio-channel-group"), "openrouter")
            self.assertEqual(or_post[2].get("x-studio-request-model"), "bytedance/seedance-2.5-flash")
            self.assertEqual(or_post[3]["model"], "bytedance/seedance-2.5-flash")
            self.assertEqual(or_post[3]["resolution"], "720p")
            self.assertEqual(or_post[3]["duration"], 30)
            self.assertEqual(or_post[3]["aspect_ratio"], "16:9")
            self.assertTrue(or_post[3]["generate_audio"])
            self.assertNotIn("frame_images", or_post[3])
            self.assertEqual(len(or_post[3]["input_references"]), 4)

            # 3) SoonStudio OpenRouter: first/last frame ONLY (no video/audio) -> frame_images ONLY, external CDN must NOT receive Authorization
            res_or_fl = await main.canvas_video(main.CanvasVideoRequest(
                prompt="seedance keyframe transition",
                provider_id="soonstudio",
                model="bytedance/seedance-2.5-flash",
                resolution="480p",
                aspect_ratio="9:16",
                duration=5,
                images=[
                    {"url": "https://cdn.example.test/start.png", "role": "first_frame"},
                    {"url": "https://cdn.example.test/end.png", "role": "last_frame"},
                ],
            ))
            self.assertEqual(res_or_fl["task_id"], "or-job-fl")
            self.assertTrue(res_or_fl["videos"][0].startswith("/assets/output/soon_or_"))

            or_fl_post = [c for c in calls if c[1].endswith("/openrouter/v1/videos") and c[0] == "POST"][-1]
            self.assertIn("frame_images", or_fl_post[3])
            self.assertNotIn("input_references", or_fl_post[3])
            self.assertEqual(len(or_fl_post[3]["frame_images"]), 2)
            self.assertEqual(or_fl_post[3]["frame_images"][0]["frame_type"], "first_frame")
            self.assertEqual(or_fl_post[3]["frame_images"][1]["frame_type"], "last_frame")

            cdn_dl = [c for c in calls if c[1] == "https://cdn.example.test/seedance_cdn.mp4"][-1]
            self.assertNotIn("authorization", cdn_dl[2])
            self.assertNotIn("x-studio-channel-group", cdn_dl[2])


if __name__ == "__main__":
    unittest.main()

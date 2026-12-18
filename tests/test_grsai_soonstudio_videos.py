import asyncio
import base64
import io
import json
import os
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
        self.history_file = self.root / "history.json"
        self.output.mkdir(parents=True)
        self.canvases.mkdir()
        self.history_file.write_text("[]", encoding="utf-8")
        self.patches = [
            patch.object(main, "ASSETS_DIR", str(self.assets)),
            patch.object(main, "OUTPUT_OUTPUT_DIR", str(self.output)),
            patch.object(main, "MEDIA_PREVIEW_DIR", str(self.preview)),
            patch.object(main, "CANVAS_DIR", str(self.canvases)),
            patch.object(main, "HISTORY_FILE", str(self.history_file)),
            patch.object(main, "_HISTORY_MEM_CACHE", {"path": "", "mtime_ns": None, "size": None, "items": None}),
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

        # Single first_frame (missing last_frame) without audio => sends firstFrame for I2V (no images/lastFrame)
        pl_only_first = main.build_grsai_video_payload(main.CanvasVideoRequest(
            prompt="only start frame",
            provider_id="grsai",
            model="minimax-h3",
            images=[{"url": img_a, "role": "first_frame"}],
        ), "minimax-h3")
        self.assertEqual(pl_only_first["firstFrame"], img_a)
        self.assertNotIn("lastFrame", pl_only_first)
        self.assertNotIn("images", pl_only_first)

        # Un-roled reference images => sends images list (R2V)
        pl_unroled = main.build_grsai_video_payload(main.CanvasVideoRequest(
            prompt="reference style",
            provider_id="grsai",
            model="minimax-h3",
            images=[{"url": img_a}],
        ), "minimax-h3")
        self.assertEqual(pl_unroled["images"], [img_a])
        self.assertNotIn("firstFrame", pl_unroled)
        self.assertNotIn("lastFrame", pl_unroled)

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

    async def test_soonstudio_runware_generic_video_models_and_constraints(self):
        # Kling 4.0: 3..30s, official 720p/1080p/4K pairs (only 16:9, 1:1, 9:16, 21:9 exist on Runware; 4:3->16:9, 3:4->9:16)
        t_k4_t2v = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="product orbit",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0",
                resolution="1080p",
                aspect_ratio="4:3",
                duration=45,
                generate_audio=True,
            ),
            "klingai:kling-video@4.0",
            "uuid-k4-t2v",
        )
        self.assertEqual(t_k4_t2v["duration"], 30)
        self.assertEqual((t_k4_t2v["width"], t_k4_t2v["height"]), (1920, 1080))
        self.assertNotIn("resolution", t_k4_t2v)
        self.assertNotIn("settings", t_k4_t2v)

        # Kling 4.0 official dimension pairs across 720p/1080p (720p 1:1 -> 940x940, 21:9 -> 1460x624 / 2200x940)
        t_k4_720_sq = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="square t2v",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0",
                resolution="720p",
                aspect_ratio="1:1",
                duration=5,
            ),
            "klingai:kling-video@4.0",
            "uuid-k4-720-sq",
        )
        self.assertEqual((t_k4_720_sq["width"], t_k4_720_sq["height"]), (940, 940))
        self.assertNotIn("resolution", t_k4_720_sq)

        t_k4_720_wide = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="ultrawide t2v",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0",
                resolution="720p",
                aspect_ratio="21:9",
                duration=5,
            ),
            "klingai:kling-video@4.0",
            "uuid-k4-720-wide",
        )
        self.assertEqual((t_k4_720_wide["width"], t_k4_720_wide["height"]), (1460, 624))

        t_k4_1080_wide = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="ultrawide 1080p t2v",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0",
                resolution="1080p",
                aspect_ratio="21:9",
                duration=5,
            ),
            "klingai:kling-video@4.0",
            "uuid-k4-1080-wide",
        )
        self.assertEqual((t_k4_1080_wide["width"], t_k4_1080_wide["height"]), (2200, 940))

        # Kling 4.0 T2V with keep_ratio / adaptive / "" MUST use width/height (default 1080p 16:9), NEVER resolution without inputs
        for ar_val in ("keep_ratio", "adaptive", ""):
            t_k4_keep = await main.build_soonstudio_runware_video_task(
                main.CanvasVideoRequest(
                    prompt="adaptive frame",
                    provider_id="soonstudio",
                    model="klingai:kling-video@4.0",
                    resolution="",
                    aspect_ratio=ar_val,
                    duration=2,
                ),
                "klingai:kling-video@4.0",
                f"uuid-k4-{ar_val or 'empty'}",
            )
            self.assertEqual(t_k4_keep["duration"], 3)
            self.assertEqual((t_k4_keep["width"], t_k4_keep["height"]), (1920, 1080))
            self.assertNotIn("resolution", t_k4_keep)

        # Kling 4.0 frameImages & inputs.video use resolution (no width/height); referenceImages/referenceVideos use width/height for explicit aspect ratio and resolution for keep_ratio
        t_k4_frame = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="frame animation",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0",
                resolution="720p",
                aspect_ratio="9:16",
                images=[{"url": "https://cdn.example.test/start.png", "role": "first_frame"}],
            ),
            "klingai:kling-video@4.0",
            "uuid-k4-frame",
        )
        self.assertEqual(t_k4_frame["resolution"], "720p")
        self.assertNotIn("width", t_k4_frame)
        self.assertIn("frameImages", t_k4_frame["inputs"])

        t_k4_refimg_explicit = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="multi image ref",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0",
                resolution="1080p",
                aspect_ratio="9:16",
                multimodal=True,
                images=[{"url": "https://cdn.example.test/ref1.png"}],
            ),
            "klingai:kling-video@4.0",
            "uuid-k4-ref-explicit",
        )
        self.assertEqual((t_k4_refimg_explicit["width"], t_k4_refimg_explicit["height"]), (1080, 1920))
        self.assertNotIn("resolution", t_k4_refimg_explicit)
        self.assertIn("referenceImages", t_k4_refimg_explicit["inputs"])

        t_k4_refvid_explicit = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="Follow <<<video_1>>> camera",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0",
                resolution="720p",
                aspect_ratio="9:16",
                videos=["https://cdn.example.test/ref.mp4"],
            ),
            "klingai:kling-video@4.0",
            "uuid-k4-refvid-explicit",
        )
        self.assertEqual((t_k4_refvid_explicit["width"], t_k4_refvid_explicit["height"]), (720, 1280))
        self.assertNotIn("resolution", t_k4_refvid_explicit)
        self.assertIn("referenceVideos", t_k4_refvid_explicit["inputs"])

        t_k4_refvid_keep = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="Follow <<<video_1>>> camera",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0",
                resolution="720p",
                aspect_ratio="keep_ratio",
                videos=["https://cdn.example.test/ref.mp4"],
            ),
            "klingai:kling-video@4.0",
            "uuid-k4-refvid-keep",
        )
        self.assertEqual(t_k4_refvid_keep["resolution"], "720p")
        self.assertNotIn("width", t_k4_refvid_keep)

        # Kling 4.0 Flash: locked to 720p and max 20s, 4:3 maps to 1280x720, keep_ratio T2V still fills 1280x720, 21:9 uses 1464x628, never resolution
        t_k4f = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="flash shot",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0-flash",
                resolution="1080p",
                aspect_ratio="4:3",
                duration=28,
            ),
            "klingai:kling-video@4.0-flash",
            "uuid-k4f",
        )
        self.assertEqual(t_k4f["duration"], 20)
        self.assertEqual((t_k4f["width"], t_k4f["height"]), (1280, 720))
        self.assertNotIn("resolution", t_k4f)

        t_k4f_keep_t2v = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="flash adaptive t2v",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0-flash",
                resolution="",
                aspect_ratio="keep_ratio",
                duration=5,
            ),
            "klingai:kling-video@4.0-flash",
            "uuid-k4f-keep-t2v",
        )
        self.assertEqual((t_k4f_keep_t2v["width"], t_k4f_keep_t2v["height"]), (1280, 720))
        self.assertNotIn("resolution", t_k4f_keep_t2v)

        t_k4f_wide = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="flash ultrawide",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0-flash",
                resolution="720p",
                aspect_ratio="21:9",
                duration=5,
            ),
            "klingai:kling-video@4.0-flash",
            "uuid-k4f-wide",
        )
        self.assertEqual((t_k4f_wide["width"], t_k4f_wide["height"]), (1464, 628))
        self.assertNotIn("resolution", t_k4f_wide)

        # Kling 4.0 Flash single video (auto + ordinary prompt) -> prompt-based video edit (inputs.video), keep_ratio omits resolution/width/height/settings
        t_k4f_edit = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="turn the sky into sunset",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0-flash",
                resolution="",
                aspect_ratio="keep_ratio",
                duration=4,
                generate_audio=True,
                videos=["https://cdn.example.test/ref.mp4"],
            ),
            "klingai:kling-video@4.0-flash",
            "uuid-k4f-edit",
        )
        self.assertEqual(t_k4f_edit["duration"], 4)
        self.assertNotIn("resolution", t_k4f_edit)
        self.assertNotIn("width", t_k4f_edit)
        self.assertNotIn("settings", t_k4f_edit)
        self.assertEqual(t_k4f_edit["inputs"]["video"], "https://cdn.example.test/ref.mp4")
        self.assertNotIn("referenceVideos", t_k4f_edit["inputs"])

        # Explicit reference mode or Video 1 prompt switches Kling 4.0 Flash to inputs.referenceVideos
        t_k4f_ref = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="Extend Video 1 into a wider shot",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0-flash",
                resolution="",
                aspect_ratio="keep_ratio",
                duration=4,
                videos=["https://cdn.example.test/ref.mp4"],
            ),
            "klingai:kling-video@4.0-flash",
            "uuid-k4f-ref",
        )
        self.assertEqual(t_k4f_ref["inputs"]["referenceVideos"], ["https://cdn.example.test/ref.mp4"])
        self.assertNotIn("video", t_k4f_ref["inputs"])

        # Kling 3-omni / 3-pro: 3..15s, NEVER send resolution or settings.audio; T2V uses official width/height
        t_k3_ref = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="kling 3 omni ref",
                provider_id="soonstudio",
                model="klingai:kling-video@3-omni",
                resolution="720p",
                duration=20,
                generate_audio=True,
                images=[{"url": "https://cdn.example.test/ref.png"}],
                videos=["https://cdn.example.test/ref.mp4"],
                audios=["https://cdn.example.test/ref.mp3"],
            ),
            "klingai:kling-video@3-omni",
            "uuid-k3-ref",
        )
        self.assertEqual(t_k3_ref["duration"], 15)
        self.assertNotIn("resolution", t_k3_ref)
        self.assertNotIn("settings", t_k3_ref)
        self.assertIn("referenceImages", t_k3_ref["inputs"])
        self.assertIn("referenceVideos", t_k3_ref["inputs"])
        self.assertIn("referenceAudios", t_k3_ref["inputs"])
        self.assertNotIn("frameImages", t_k3_ref["inputs"])

        t_k3_t2v = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="kling 3 pro t2v",
                provider_id="soonstudio",
                model="klingai:kling-video@3-pro",
                resolution="1080p",
                aspect_ratio="16:9",
                duration=5,
                generate_audio=True,
            ),
            "klingai:kling-video@3-pro",
            "uuid-k3-t2v",
        )
        self.assertEqual((t_k3_t2v["width"], t_k3_t2v["height"]), (1920, 1080))
        self.assertNotIn("resolution", t_k3_t2v)
        self.assertNotIn("settings", t_k3_t2v)

        t_k3_t2v_720 = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="kling 3 pro t2v 720",
                provider_id="soonstudio",
                model="klingai:kling-video@3-pro",
                resolution="720p",
                aspect_ratio="16:9",
                duration=5,
            ),
            "klingai:kling-video@3-pro",
            "uuid-k3-t2v-720",
        )
        self.assertEqual((t_k3_t2v_720["width"], t_k3_t2v_720["height"]), (1280, 720))
        self.assertNotIn("resolution", t_k3_t2v_720)

        # Generic Runware AIR model with 1..2 un-tagged images uses frameImages and omits resolution
        t_gen_i2v = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="generic air animate",
                provider_id="soonstudio",
                model="vidu:2@1",
                resolution="480p",
                duration=8,
                images=[
                    {"url": "https://cdn.example.test/f1.png"},
                    {"url": "https://cdn.example.test/f2.png"},
                ],
            ),
            "vidu:2@1",
            "uuid-gen-i2v",
        )
        self.assertNotIn("resolution", t_gen_i2v)
        self.assertEqual(
            t_gen_i2v["inputs"]["frameImages"],
            [
                {"image": "https://cdn.example.test/f1.png", "frame": "first"},
                {"image": "https://cdn.example.test/f2.png", "frame": "last"},
            ],
        )

    async def test_soonstudio_runware_image_inference_and_online_result(self):
        self.assertTrue(main.is_soonstudio_runware_image_model("runware:400@1"))
        self.assertTrue(main.is_soonstudio_runware_image_model("bfl:2@1"))
        self.assertTrue(main.is_soonstudio_runware_image_model("bytedance:5@0"))
        self.assertFalse(main.is_soonstudio_runware_image_model("seedream-v5-pro"))
        self.assertFalse(main.is_soonstudio_runware_image_model("bytedance/seedance-2.5-flash"))

        t_img = await main.build_soonstudio_runware_image_task(
            "studio watch",
            "1005x703",
            "runware:400@1",
            "uuid-img-1",
            reference_images=[{"url": "https://cdn.example.test/ref.png"}],
            output_format="webp",
        )
        self.assertEqual(t_img["taskType"], "imageInference")
        self.assertEqual(t_img["deliveryMethod"], "async")
        self.assertEqual(t_img["outputFormat"], "WEBP")
        self.assertEqual(t_img["width"] % 16, 0)
        self.assertEqual(t_img["height"] % 16, 0)
        self.assertEqual(t_img["inputs"]["referenceImages"], ["https://cdn.example.test/ref.png"])

        t_mask = await main.build_soonstudio_runware_image_task(
            "replace dial",
            "1024x1024",
            "bfl:2@1",
            "uuid-img-mask",
            reference_images=[
                {"url": "https://cdn.example.test/base.png"},
                {"url": "https://cdn.example.test/base_mask.png", "role": "mask"},
            ],
        )
        self.assertEqual(t_mask["seedImage"], "https://cdn.example.test/base.png")
        self.assertEqual(t_mask["maskImage"], "https://cdn.example.test/base_mask.png")

        png_bytes = base64.b64decode(make_png_data_url((32, 32)).split(",", 1)[1])
        calls = []
        poll_count = {"n": 0}

        def handler(request: httpx.Request) -> httpx.Response:
            body_bytes = request.content or b""
            body = json.loads(body_bytes.decode("utf-8")) if body_bytes else None
            calls.append((request.method, str(request.url), dict(request.headers), body))
            if request.url.path == "/runware/v1" and request.method == "POST":
                tid = body[0]["taskUUID"]
                return httpx.Response(200, json={
                    "task_uuid": tid,
                    "status": "queued",
                    "status_url": f"https://api.soonstudio.ai/runware/requests/{tid}",
                })
            if request.url.path.startswith("/runware/requests/") and request.method == "GET":
                poll_count["n"] += 1
                tid = request.url.path.rsplit("/", 1)[-1]
                if poll_count["n"] == 1:
                    return httpx.Response(200, json={"data": [{"taskUUID": tid, "status": "processing"}]})
                return httpx.Response(200, json={
                    "data": [{
                        "taskType": "imageInference",
                        "taskUUID": tid,
                        "status": "success",
                        "imageURL": "https://cdn.example.test/rw_out.png",
                        "cost": 0.02,
                    }]
                })
            if request.url.host == "cdn.example.test" and request.url.path == "/rw_out.png":
                return httpx.Response(200, content=png_bytes, headers={"content-type": "image/png"})
            raise AssertionError(f"Unexpected HTTP call: {request.method} {request.url}")

        with patch.object(main, "get_api_provider", return_value=self.soonstudio), \
             patch.object(main, "provider_env_key_value", return_value="sk-soon-test"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            res = await main.build_online_image_result(main.OnlineImageRequest(
                prompt="luxury perfume bottle",
                size="1024x1024",
                provider_id="soonstudio",
                model="runware:400@1",
                output_format="png",
                reference_images=[{"url": make_png_data_url()}],
            ))

        self.assertEqual(len(res["images"]), 1)
        self.assertTrue(res["images"][0].startswith("/assets/output/soon_rw_"))
        self.assertTrue((self.output / Path(res["images"][0]).name).exists())
        post_call = [c for c in calls if c[0] == "POST" and c[1].endswith("/runware/v1")][0]
        self.assertEqual(post_call[2].get("authorization"), "Bearer sk-soon-test")
        self.assertEqual(post_call[2].get("x-studio-channel-group"), "runware")
        self.assertEqual(post_call[2].get("x-studio-request-model"), "runware/*")
        self.assertEqual(post_call[3][0]["taskType"], "imageInference")
        self.assertEqual(post_call[3][0]["model"], "runware:400@1")
        self.assertTrue(post_call[3][0]["includeCost"])
        # Remote CDN image must only be downloaded once (inside generate_soonstudio_runware_image, not again in build_online_image_result)
        cdn_gets = [c for c in calls if c[1] == "https://cdn.example.test/rw_out.png"]
        self.assertEqual(len(cdn_gets), 1)

    async def test_soonstudio_runware_connection_probe_and_error_translation(self):
        group_err = json.dumps({
            "error": {
                "type": "group_not_allowed",
                "message": 'Channel group "runware" is not allowed for this API key.',
            }
        })
        invalid_err = json.dumps({
            "error": {
                "type": "invalid_runware_request",
                "message": "Use a live Runware model AIR and its documented taskType.",
            }
        })
        self.assertIn("runware 分组", main.friendly_video_error_detail(group_err, "klingai:kling-video@4.0"))
        self.assertIn("runware 分组", main.friendly_image_error_detail(group_err, model="runware:400@1"))
        self.assertIn("AIR", main.friendly_video_error_detail(invalid_err, "klingai:kling-video@4.5-preview"))
        self.assertIn("klingai:kling-video@4.5-preview", main.friendly_video_error_detail(invalid_err, "klingai:kling-video@4.5-preview"))

        param_err = json.dumps({
            "error": {
                "type": "invalid_runware_request",
                "message": "task.resolution is not supported.",
            }
        })
        param_msg = main.friendly_video_error_detail(param_err, "klingai:kling-video@4.0-flash")
        self.assertIn("task.resolution is not supported.", param_msg)
        self.assertNotIn("AIR", param_msg)

        mode = {"rw_status": 404}

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/v1/models":
                return httpx.Response(200, json={"data": [{"id": "gpt-image-2"}, {"id": "seedream-v5-pro"}]})
            if request.url.path == f"/runware/requests/{main.RUNWARE_PROBE_UUID}":
                self.assertEqual(request.headers.get("x-studio-channel-group"), "runware")
                st = mode["rw_status"]
                if st == 404:
                    return httpx.Response(404, json={"errors": [{"message": "not found"}]})
                if st == 200:
                    return httpx.Response(200, json={"data": []})
                if st == 403:
                    return httpx.Response(403, text=group_err)
                return httpx.Response(401, json={"error": {"message": "Unauthorized"}})
            raise AssertionError(f"Unexpected call: {request.method} {request.url}")

        with patch.object(main, "provider_env_key_value", return_value="sk-probe-test"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            # Dedicated /runware URL: 404 & 200 pass, 403 & 401 fail with clear Chinese hints
            mode["rw_status"] = 404
            r_404 = await main.test_provider_connection(main.TestConnectionPayload(
                base_url="https://api.soonstudio.ai/runware",
                api_key="sk-rw-key",
                provider_id="soonstudio-runware",
            ))
            self.assertTrue(r_404["ok"])
            self.assertTrue(r_404["runware_ok"])
            self.assertIn("runware:400@1", r_404["image_models"])
            self.assertIn("klingai:kling-video@4.0", r_404["video_models"])

            mode["rw_status"] = 200
            r_200 = await main.test_provider_connection(main.TestConnectionPayload(
                base_url="https://api.soonstudio.ai/runware",
                api_key="sk-rw-key",
            ))
            self.assertTrue(r_200["ok"])

            mode["rw_status"] = 403
            r_403 = await main.test_provider_connection(main.TestConnectionPayload(
                base_url="https://api.soonstudio.ai/runware",
                api_key="sk-rw-key",
            ))
            self.assertFalse(r_403["ok"])
            self.assertFalse(r_403["runware_ok"])
            self.assertEqual(r_403["status"], 403)
            self.assertIn("未开通 runware 分组", r_403["message"])

            mode["rw_status"] = 401
            r_401 = await main.test_provider_connection(main.TestConnectionPayload(
                base_url="https://api.soonstudio.ai/runware",
                api_key="sk-rw-key",
            ))
            self.assertFalse(r_401["ok"])
            self.assertEqual(r_401["status"], 401)

            # Standard /v1 URL: preserves /v1/models success and attaches runware_ok status
            mode["rw_status"] = 404
            v1_ok = await main.test_provider_connection(main.TestConnectionPayload(
                base_url="https://api.soonstudio.ai/v1",
                provider_id="soonstudio",
            ))
            self.assertTrue(v1_ok["ok"])
            self.assertTrue(v1_ok["runware_ok"])
            self.assertIn("Runware 分组：已开通", v1_ok["message"])

            mode["rw_status"] = 403
            v1_no_rw = await main.test_provider_connection(main.TestConnectionPayload(
                base_url="https://api.soonstudio.ai/v1",
                provider_id="soonstudio",
            ))
            self.assertTrue(v1_no_rw["ok"])
            self.assertFalse(v1_no_rw["runware_ok"])
            self.assertIn("Runware 分组：未开通", v1_no_rw["message"])

    async def test_soonstudio_runware_video_edit_mode_4k_auto_duration_and_audio_filtering(self):
        v1 = "https://cdn.example.test/clip1.mp4"
        v2 = "https://cdn.example.test/clip2.mp4"
        a1 = "https://cdn.example.test/bgm.mp3"

        # 1) Kling 4.0 / Kling 4.0 Flash / HappyWan single-video auto -> inputs.video (never both)
        for model_id in ("klingai:kling-video@4.0", "klingai:kling-video@4.0-flash", "alibaba:happywan@0"):
            t_edit = await main.build_soonstudio_runware_video_task(
                main.CanvasVideoRequest(
                    prompt="change background to snowy mountains",
                    provider_id="soonstudio",
                    model=model_id,
                    videos=[v1],
                ),
                model_id,
                f"uuid-edit-{model_id}",
            )
            self.assertEqual(t_edit["inputs"].get("video"), v1)
            self.assertNotIn("referenceVideos", t_edit["inputs"])

            # Explicit reference mode overrides auto edit
            t_force_ref = await main.build_soonstudio_runware_video_task(
                main.CanvasVideoRequest(
                    prompt="change background to snowy mountains",
                    provider_id="soonstudio",
                    model=model_id,
                    videos=[v1],
                    video_input_mode="reference",
                ),
                model_id,
                f"uuid-ref-{model_id}",
            )
            self.assertEqual(t_force_ref["inputs"].get("referenceVideos"), [v1])
            self.assertNotIn("video", t_force_ref["inputs"])

            # Multi-video auto -> referenceVideos, explicit edit -> inputs.video (first)
            t_multi = await main.build_soonstudio_runware_video_task(
                main.CanvasVideoRequest(
                    prompt="combine scenes",
                    provider_id="soonstudio",
                    model=model_id,
                    videos=[v1, v2],
                ),
                model_id,
                f"uuid-multi-{model_id}",
            )
            self.assertEqual(t_multi["inputs"].get("referenceVideos"), [v1, v2])
            self.assertNotIn("video", t_multi["inputs"])

            t_force_edit = await main.build_soonstudio_runware_video_task(
                main.CanvasVideoRequest(
                    prompt="<<<video_1>>> style transfer",
                    provider_id="soonstudio",
                    model=model_id,
                    videos=[v1, v2],
                    video_input_mode="edit",
                ),
                model_id,
                f"uuid-fedit-{model_id}",
            )
            self.assertEqual(t_force_edit["inputs"].get("video"), v1)
            self.assertNotIn("referenceVideos", t_force_edit["inputs"])

        # Prompt keywords force referenceVideos in auto mode (including Chinese suffix without whitespace)
        for ref_prompt in (
            "Keep <<<video_1>>> motion",
            "Follow video 1 camera",
            "沿用Video 1中的主角",
            "参考视频1的动作",
            "保留视频1画风",
        ):
            t_kw = await main.build_soonstudio_runware_video_task(
                main.CanvasVideoRequest(
                    prompt=ref_prompt,
                    provider_id="soonstudio",
                    model="klingai:kling-video@4.0",
                    videos=[v1],
                ),
                "klingai:kling-video@4.0",
                "uuid-kw",
            )
            self.assertEqual(t_kw["inputs"].get("referenceVideos"), [v1], msg=ref_prompt)
            self.assertNotIn("video", t_kw["inputs"], msg=ref_prompt)

        # 2) Kling 4.0 & Kling 4.0 Flash filter unsupported referenceAudios and skip uploading audio refs
        media_calls = []
        orig_media = main.soonstudio_video_media_url

        async def tracking_media(value, *, is_image=False):
            media_calls.append((value, is_image))
            return await orig_media(value, is_image=is_image)

        with patch.object(main, "soonstudio_video_media_url", side_effect=tracking_media):
            t_k4_audio = await main.build_soonstudio_runware_video_task(
                main.CanvasVideoRequest(
                    prompt="relight car",
                    provider_id="soonstudio",
                    model="klingai:kling-video@4.0",
                    videos=[v1],
                    audios=[a1],
                ),
                "klingai:kling-video@4.0",
                "uuid-k4-noaudio",
            )
            self.assertEqual(t_k4_audio["inputs"], {"video": v1})
            self.assertNotIn("referenceAudios", t_k4_audio["inputs"])
            self.assertEqual(media_calls, [(v1, False)])

            media_calls.clear()
            t_k4f_audio_only = await main.build_soonstudio_runware_video_task(
                main.CanvasVideoRequest(
                    prompt="portrait animation",
                    provider_id="soonstudio",
                    model="klingai:kling-video@4.0-flash",
                    images=[{"url": "https://cdn.example.test/start.png", "role": "first_frame"}],
                    audios=[a1],
                ),
                "klingai:kling-video@4.0-flash",
                "uuid-k4f-noaudio",
            )
            self.assertNotIn("referenceAudios", t_k4f_audio_only["inputs"])
            self.assertIn("frameImages", t_k4f_audio_only["inputs"])
            self.assertEqual(media_calls, [("https://cdn.example.test/start.png", True)])

        # 3) Kling 4.0 4k resolution dimensions (T2V, 4:3->16:9, 3:4->9:16) and resolution="4k" (with inputs.video)
        expected_4k = {
            "16:9": (3840, 2160),
            "9:16": (2160, 3840),
            "1:1": (2880, 2880),
            "4:3": (3840, 2160),
            "3:4": (2160, 3840),
            "21:9": (4396, 1884),
        }
        for ar, (exp_w, exp_h) in expected_4k.items():
            t_4k = await main.build_soonstudio_runware_video_task(
                main.CanvasVideoRequest(
                    prompt="4k cityscape",
                    provider_id="soonstudio",
                    model="klingai:kling-video@4.0",
                    resolution="4k",
                    aspect_ratio=ar,
                    duration=5,
                ),
                "klingai:kling-video@4.0",
                f"uuid-4k-{ar}",
            )
            self.assertEqual((t_4k["width"], t_4k["height"]), (exp_w, exp_h), msg=ar)
            self.assertNotIn("resolution", t_4k)

        t_4k_edit = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="upscale to snow",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0",
                resolution="4k",
                aspect_ratio="16:9",
                videos=[v1],
            ),
            "klingai:kling-video@4.0",
            "uuid-4k-edit",
        )
        self.assertEqual(t_4k_edit["resolution"], "4k")
        self.assertNotIn("width", t_4k_edit)
        self.assertEqual(t_4k_edit["inputs"], {"video": v1})

        # 4) HappyWan duration="auto" / "" / 0 and numeric strings + non-HappyWan safe fallback
        for auto_val in ("auto", "AUTO", "", 0):
            t_hw_auto = await main.build_soonstudio_runware_video_task(
                main.CanvasVideoRequest(
                    prompt="auto match video duration",
                    provider_id="soonstudio",
                    model="alibaba:happywan@0",
                    duration=auto_val,
                    videos=[v1],
                ),
                "alibaba:happywan@0",
                "uuid-hw-auto",
            )
            self.assertEqual(t_hw_auto["duration"], "auto")
            self.assertEqual(t_hw_auto["inputs"], {"video": v1})

        t_hw_str_num = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="explicit 12s",
                provider_id="soonstudio",
                model="alibaba:happywan@0",
                duration="12",
            ),
            "alibaba:happywan@0",
            "uuid-hw-str-12",
        )
        self.assertEqual(t_hw_str_num["duration"], 12)

        t_k4_auto_fallback = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="non-happywan auto duration fallback",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0",
                duration="auto",
            ),
            "klingai:kling-video@4.0",
            "uuid-k4-auto",
        )
        self.assertEqual(t_k4_auto_fallback["duration"], 5)

        t_k45_auto_fallback = await main.build_soonstudio_runware_video_task(
            main.CanvasVideoRequest(
                prompt="kling 4.5 auto fallback",
                provider_id="soonstudio",
                model="klingai:kling-video@4.5-preview",
                duration="auto",
            ),
            "klingai:kling-video@4.5-preview",
            "uuid-k45-auto",
        )
        self.assertEqual(t_k45_auto_fallback["duration"], 10)

        p_or_auto = await main.build_soonstudio_openrouter_video_payload(
            main.CanvasVideoRequest(
                prompt="seedance auto fallback",
                provider_id="soonstudio",
                model="bytedance/seedance-2.5-flash",
                duration="auto",
            ),
            "bytedance/seedance-2.5-flash",
        )
        self.assertEqual(p_or_auto["duration"], 5)
        self.assertEqual(main.grsai_video_duration("auto", "720p", "happywan"), 5)
        self.assertEqual(main.jimeng_video_duration("auto", "seedance2.0", "text2video"), 5)
        self.assertEqual(main.volcengine_video_duration("auto"), 5)
        self.assertEqual(main.safe_video_duration_int("not-a-number", 7), 7)

    async def test_soonstudio_relative_polling_urls_no_retry_on_unsupported_protocol_and_seedance_edit(self):
        # 1) resolve_soonstudio_url resolves relative, protocol-relative, absolute, and invalid URLs cleanly
        origin = "https://api.soonstudio.ai"
        self.assertEqual(
            main.resolve_soonstudio_url(origin, "/runware/requests/task-123"),
            "https://api.soonstudio.ai/runware/requests/task-123",
        )
        self.assertEqual(
            main.resolve_soonstudio_url(origin, "/openrouter/v1/videos/job-456"),
            "https://api.soonstudio.ai/openrouter/v1/videos/job-456",
        )
        self.assertEqual(
            main.resolve_soonstudio_url(origin, "//cdn.soonstudio.ai/out.mp4"),
            "https://cdn.soonstudio.ai/out.mp4",
        )
        self.assertEqual(
            main.resolve_soonstudio_url(origin, "https://vm.runware.ai/v.mp4"),
            "https://vm.runware.ai/v.mp4",
        )
        self.assertEqual(main.resolve_soonstudio_url(origin, "", "https://fallback.test/x"), "https://fallback.test/x")
        self.assertEqual(main.resolve_soonstudio_url(origin, "ftp://bad.host/x", "https://fallback.test/x"), "https://fallback.test/x")

        # 2) _sanitize_no_proxy_env strips brackets around IPv6 literals so httpx.AsyncClient(trust_env=True) works
        with patch.dict(
            os.environ,
            {
                "NO_PROXY": "localhost,127.0.0.1,[::1]",
                "no_proxy": "localhost,127.0.0.0-127.255.255.255,::1,127.0.0.1,[::1]",
            },
            clear=False,
        ):
            main._sanitize_no_proxy_env()
            self.assertEqual(os.environ["NO_PROXY"], "localhost,127.0.0.1,::1")
            self.assertEqual(os.environ["no_proxy"], "localhost,127.0.0.0-127.255.255.255,::1,127.0.0.1")
            async with REAL_ASYNC_CLIENT(trust_env=True) as client:
                self.assertFalse(client.is_closed)

        # 3) Relative status_url / polling_url end-to-end across Runware video, Runware image, and OpenRouter video
        png_bytes = base64.b64decode(make_png_data_url((32, 32)).split(",", 1)[1])
        calls = []
        or_submit_bodies = []

        def handler(request: httpx.Request) -> httpx.Response:
            body_bytes = request.content or b""
            body = json.loads(body_bytes.decode("utf-8")) if body_bytes else None
            calls.append((request.method, str(request.url), dict(request.headers), body))

            if request.url.path == "/runware/v1" and request.method == "POST":
                tid = body[0]["taskUUID"]
                return httpx.Response(202, json={
                    "task_uuid": tid,
                    "status": "queued",
                    "status_url": f"/runware/requests/{tid}",
                })

            if request.url.path.startswith("/runware/requests/") and request.method == "GET":
                tid = request.url.path.rsplit("/", 1)[-1]
                if "img" in tid or any(c[3] and isinstance(c[3], list) and c[3][0].get("taskUUID") == tid and c[3][0].get("taskType") == "imageInference" for c in calls if c[0] == "POST"):
                    return httpx.Response(200, json={
                        "data": [{
                            "taskType": "imageInference",
                            "taskUUID": tid,
                            "status": "success",
                            "imageURL": "https://cdn.example.test/rw_rel_img.png",
                        }]
                    })
                return httpx.Response(200, json={
                    "data": [{
                        "taskType": "videoInference",
                        "taskUUID": tid,
                        "status": "success",
                        "videoURL": "https://cdn.example.test/rw_rel_vid.mp4",
                    }]
                })

            if request.url.path == "/openrouter/v1/videos" and request.method == "POST":
                or_submit_bodies.append(body)
                if body.get("duration") != -1:
                    return httpx.Response(202, json={
                        "id": "or-rel-fail-1",
                        "status": "queued",
                        "polling_url": "/openrouter/v1/videos/or-rel-fail-1",
                    })
                return httpx.Response(202, json={
                    "id": "or-rel-ok-2",
                    "status": "queued",
                    "polling_url": "/openrouter/v1/videos/or-rel-ok-2",
                })

            if request.url.path == "/openrouter/v1/videos/or-rel-fail-1" and request.method == "GET":
                return httpx.Response(200, json={
                    "id": "or-rel-fail-1",
                    "polling_url": "/openrouter/v1/videos/or-rel-fail-1",
                    "status": "failed",
                    "error": (
                        "The parameter `duration` specified in the request is not valid. "
                        "Seedance identified your task as video editing based on your prompt. "
                        "Issues: [0] `duration` must be -1."
                    ),
                })

            if request.url.path == "/openrouter/v1/videos/or-rel-ok-2" and request.method == "GET":
                return httpx.Response(200, json={
                    "id": "or-rel-ok-2",
                    "polling_url": "/openrouter/v1/videos/or-rel-ok-2",
                    "status": "completed",
                    "videos": [{"url": "/openrouter/v1/videos/or-rel-ok-2/content?index=0"}],
                })

            if request.url.path == "/openrouter/v1/videos/or-rel-ok-2/content" and request.method == "GET":
                self.assertEqual(request.headers.get("authorization"), "Bearer sk-soon-test")
                self.assertEqual(request.headers.get("x-studio-channel-group"), "openrouter")
                return httpx.Response(200, content=DUMMY_MP4, headers={"content-type": "video/mp4"})

            if request.url.host == "cdn.example.test" and request.url.path == "/rw_rel_vid.mp4":
                return httpx.Response(200, content=DUMMY_MP4, headers={"content-type": "video/mp4"})

            if request.url.host == "cdn.example.test" and request.url.path == "/rw_rel_img.png":
                return httpx.Response(200, content=png_bytes, headers={"content-type": "image/png"})

            raise AssertionError(f"Unexpected HTTP call: {request.method} {request.url}")

        with patch.object(main, "load_api_providers", return_value=[self.grsai, self.soonstudio]), \
             patch.object(main, "get_api_provider", return_value=self.soonstudio), \
             patch.object(main, "provider_env_key_value", return_value="sk-soon-test"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            # 3a) Runware video with relative status_url
            res_rw_vid = await main.canvas_video(main.CanvasVideoRequest(
                prompt="remove watermark from video",
                provider_id="soonstudio",
                model="klingai:kling-video@4.0-flash",
                aspect_ratio="keep_ratio",
                duration=4,
                videos=["https://cdn.example.test/source.mp4"],
            ))
            self.assertEqual((self.output / Path(res_rw_vid["videos"][0]).name).read_bytes(), DUMMY_MP4)
            self.assertTrue(any(c[0] == "GET" and c[1].startswith("https://api.soonstudio.ai/runware/requests/") for c in calls))

            # 3b) Runware image with relative status_url
            res_rw_img = await main.build_online_image_result(main.OnlineImageRequest(
                prompt="product hero shot",
                size="1024x1024",
                provider_id="soonstudio",
                model="runware:400@1",
                output_format="png",
            ))
            self.assertTrue((self.output / Path(res_rw_img["images"][0]).name).exists())

            # 3c) Seedance 2.5 Flash payload builder: auto + edit omit aspect_ratio and set duration=-1
            p_auto_edit = await main.build_soonstudio_openrouter_video_payload(
                main.CanvasVideoRequest(
                    prompt="去除原视频中部字幕和右下角水印，其余不变",
                    provider_id="soonstudio",
                    model="bytedance/seedance-2.5-flash",
                    duration=4,
                    aspect_ratio="16:9",
                    videos=["https://cdn.example.test/source.mp4"],
                ),
                "bytedance/seedance-2.5-flash",
            )
            self.assertEqual(p_auto_edit["duration"], -1)
            self.assertNotIn("aspect_ratio", p_auto_edit)

            p_explicit_edit = await main.build_soonstudio_openrouter_video_payload(
                main.CanvasVideoRequest(
                    prompt="Follow video 1 style and keep motion",
                    provider_id="soonstudio",
                    model="bytedance/seedance-2.5-flash",
                    duration=8,
                    aspect_ratio="9:16",
                    video_input_mode="edit",
                    videos=["https://cdn.example.test/source.mp4"],
                ),
                "bytedance/seedance-2.5-flash",
            )
            self.assertEqual(p_explicit_edit["duration"], -1)
            self.assertNotIn("aspect_ratio", p_explicit_edit)

            # 3d) Seedance explicit reference mode gets rejected during poll with `duration must be -1` -> retries once with duration=-1 and succeeds
            res_or_retry = await main.canvas_video(main.CanvasVideoRequest(
                prompt="去除原视频字幕",
                provider_id="soonstudio",
                model="bytedance/seedance-2.5-flash",
                duration=4,
                aspect_ratio="9:16",
                video_input_mode="reference",
                videos=["https://cdn.example.test/source.mp4"],
            ))
            self.assertEqual(res_or_retry["task_id"], "or-rel-ok-2")
            self.assertEqual((self.output / Path(res_or_retry["videos"][0]).name).read_bytes(), DUMMY_MP4)
            self.assertEqual(len(or_submit_bodies), 2)
            self.assertEqual(or_submit_bodies[0]["duration"], 4)
            self.assertEqual(or_submit_bodies[0]["aspect_ratio"], "9:16")
            self.assertEqual(or_submit_bodies[1]["duration"], -1)
            self.assertNotIn("aspect_ratio", or_submit_bodies[1])

        # 4) Non-transient httpx errors (UnsupportedProtocol) must fail immediately without 4 poll retries
        async def post_ok(*args, **kwargs):
            return httpx.Response(202, json={"id": "or-fast-fail", "polling_url": "/openrouter/v1/videos/or-fast-fail"})

        with patch.object(main, "provider_env_key_value", return_value="sk-soon-test"), \
             patch.object(main, "_is_live_scoped_http_client", return_value=True), \
             patch.object(main, "post_with_safe_proxy_fallback", side_effect=post_ok), \
             patch.object(main, "_poll_with_live_client_and_fallback", side_effect=httpx.UnsupportedProtocol("missing scheme")) as poll_mock:
            with self.assertRaises(httpx.UnsupportedProtocol):
                await main.generate_soonstudio_openrouter_video(
                    main.CanvasVideoRequest(
                        prompt="fast fail check",
                        provider_id="soonstudio",
                        model="bytedance/seedance-2.5-flash",
                    ),
                    self.soonstudio,
                    "bytedance/seedance-2.5-flash",
                )
            self.assertEqual(poll_mock.await_count, 1)

    async def test_canvas_video_async_task_lifecycle_and_error_handling(self):
        fail_tids = set()

        def handler(request: httpx.Request) -> httpx.Response:
            body_bytes = request.content or b""
            body = json.loads(body_bytes.decode("utf-8")) if body_bytes else None

            if request.url.path == "/runware/v1" and request.method == "POST":
                tid = body[0]["taskUUID"]
                if "trigger-fail" in (body[0].get("positivePrompt") or ""):
                    fail_tids.add(tid)
                return httpx.Response(202, json={
                    "task_uuid": tid,
                    "status": "queued",
                    "status_url": f"/runware/requests/{tid}",
                })

            if request.url.path.startswith("/runware/requests/") and request.method == "GET":
                tid = request.url.path.rsplit("/", 1)[-1]
                if tid in fail_tids:
                    return httpx.Response(200, json={
                        "data": [{"taskUUID": tid, "status": "failed"}],
                        "errors": [{"message": "upstream render failed"}],
                    })
                return httpx.Response(200, json={
                    "data": [{
                        "taskType": "videoInference",
                        "taskUUID": tid,
                        "status": "success",
                        "videoURL": "https://cdn.example.test/async_vid_ok.mp4",
                    }]
                })

            if request.url.host == "cdn.example.test" and request.url.path == "/async_vid_ok.mp4":
                return httpx.Response(200, content=DUMMY_MP4, headers={"content-type": "video/mp4"})

            raise AssertionError(f"Unexpected HTTP call: {request.method} {request.url}")

        async with REAL_ASYNC_CLIENT(transport=httpx.ASGITransport(app=main.app), base_url="http://testserver") as api_client:
            with patch.object(main, "CANVAS_TASKS", {}), \
                 patch.object(main, "load_api_providers", return_value=[self.grsai, self.soonstudio]), \
                 patch.object(main, "get_api_provider", return_value=self.soonstudio), \
                 patch.object(main, "provider_env_key_value", return_value="sk-soon-test"), \
                 patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
                # 1) Submit async video task -> immediately returns queued task_id
                submit_resp = await api_client.post("/api/canvas-video-tasks", json={
                    "prompt": "async success test",
                    "canvas_id": "canvas-async-1",
                    "provider_id": "soonstudio",
                    "model": "alibaba:happywan@0",
                    "duration": "auto",
                    "aspect_ratio": "keep_ratio",
                })
                self.assertEqual(submit_resp.status_code, 200)
                submit_data = submit_resp.json()
                task_id = submit_data["task_id"]
                self.assertTrue(task_id.startswith("canvas_vid_"))
                self.assertEqual(submit_data["status"], "queued")

                # Await the scheduled background task deterministically
                bg_tasks = [t for t in asyncio.all_tasks() if t is not asyncio.current_task() and "run_canvas_video_task" in repr(t)]
                if bg_tasks:
                    await asyncio.gather(*bg_tasks)

                # Both /api/canvas-video-tasks/{task_id} and /api/canvas-image-tasks/{task_id} return succeeded result
                vid_status_resp = await api_client.get(f"/api/canvas-video-tasks/{task_id}")
                img_status_resp = await api_client.get(f"/api/canvas-image-tasks/{task_id}")
                self.assertEqual(vid_status_resp.status_code, 200)
                self.assertEqual(img_status_resp.status_code, 200)
                task_obj = vid_status_resp.json()
                self.assertEqual(task_obj["status"], "succeeded")
                self.assertEqual(task_obj["canvas_id"], "canvas-async-1")
                self.assertTrue(task_obj["upstream_task_id"])
                out_url = task_obj["result"]["videos"][0]
                self.assertTrue(out_url.startswith("/assets/output/soon_rw_"))
                self.assertEqual((self.output / Path(out_url).name).read_bytes(), DUMMY_MP4)

                # 2) Failed video task records status="failed" and preserves upstream error
                fail_submit = await api_client.post("/api/canvas-video-tasks", json={
                    "prompt": "trigger-fail video task",
                    "provider_id": "soonstudio",
                    "model": "alibaba:happywan@0",
                })
                self.assertEqual(fail_submit.status_code, 200)
                fail_task_id = fail_submit.json()["task_id"]
                bg_fail_tasks = [t for t in asyncio.all_tasks() if t is not asyncio.current_task() and "run_canvas_video_task" in repr(t)]
                if bg_fail_tasks:
                    await asyncio.gather(*bg_fail_tasks)
                fail_status_resp = await api_client.get(f"/api/canvas-video-tasks/{fail_task_id}")
                self.assertEqual(fail_status_resp.status_code, 200)
                fail_obj = fail_status_resp.json()
                self.assertEqual(fail_obj["status"], "failed")
                self.assertIn("upstream render failed", fail_obj["error"])
                self.assertIn(fail_obj["upstream_task_id"], fail_tids)

                # 3) Missing task returns 404
                missing_resp = await api_client.get("/api/canvas-video-tasks/nonexistent_vid_task")
                self.assertEqual(missing_resp.status_code, 404)

    async def test_video_task_query_cancel_auth_download_grsai_and_preview_fallback(self):
        # 1) /api/video-task-query across Runware, OpenRouter (/content?index=0), and Grsai
        def query_handler(request: httpx.Request) -> httpx.Response:
            rw_ok_id = "11111111-1111-4111-8111-000000000001"
            rw_fail_id = "11111111-1111-4111-8111-000000000002"
            rw_run_id = "11111111-1111-4111-8111-000000000003"
            if request.url.path == f"/runware/requests/{rw_ok_id}":
                self.assertEqual(request.headers.get("x-studio-channel-group"), "runware")
                return httpx.Response(200, json={
                    "data": [{
                        "taskType": "videoInference",
                        "taskUUID": rw_ok_id,
                        "status": "success",
                        "videoURL": "https://cdn.example.test/rw_recovered.mp4",
                    }]
                })
            if request.url.path == f"/runware/requests/{rw_fail_id}":
                return httpx.Response(200, json={
                    "data": [{"taskUUID": rw_fail_id, "status": "failed"}],
                    "errors": [{"message": "runware render error"}],
                })
            if request.url.path == f"/runware/requests/{rw_run_id}":
                return httpx.Response(200, json={
                    "data": [{"taskUUID": rw_run_id, "status": "processing"}],
                })
            if request.url.path == "/openrouter/v1/videos/gen-vid-or-ok":
                self.assertEqual(request.headers.get("x-studio-channel-group"), "openrouter")
                return httpx.Response(200, json={
                    "id": "gen-vid-or-ok",
                    "status": "completed",
                })
            if request.url.path == "/openrouter/v1/videos/gen-vid-or-ok/content":
                self.assertEqual(request.headers.get("authorization"), "Bearer sk-soon-test")
                self.assertEqual(request.headers.get("x-studio-channel-group"), "openrouter")
                return httpx.Response(200, content=DUMMY_MP4, headers={"content-type": "video/mp4"})
            if request.url.path == "/openrouter/v1/videos/gen-vid-or-fail":
                return httpx.Response(200, json={
                    "id": "gen-vid-or-fail",
                    "status": "failed",
                    "error": {"message": "seedance invalid frame"},
                })
            if request.url.path == "/v1/api/result" and request.url.params.get("id") == "grsai-ok-1":
                return httpx.Response(200, json={
                    "status": "succeeded",
                    "results": [{"url": "https://cdn.example.test/grsai_recovered.mp4"}],
                })
            if request.url.path == "/v1/api/result" and request.url.params.get("id") == "grsai-fail-1":
                return httpx.Response(200, json={
                    "status": "failed",
                    "error": "grsai moderation rejected",
                })
            if request.url.host == "cdn.example.test" and request.url.path.endswith(".mp4"):
                return httpx.Response(200, content=DUMMY_MP4, headers={"content-type": "video/mp4"})
            raise AssertionError(f"Unexpected HTTP call: {request.method} {request.url}")

        def get_provider_side_effect(pid):
            if pid == "grsai":
                return self.grsai
            return self.soonstudio

        async with REAL_ASYNC_CLIENT(transport=httpx.ASGITransport(app=main.app), base_url="http://testserver") as api_client:
            with patch.object(main, "get_api_provider", side_effect=get_provider_side_effect), \
                 patch.object(main, "provider_env_key_value", return_value="sk-soon-test"), \
                 patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(query_handler), **kw)):
                r_rw_ok = await api_client.post("/api/video-task-query", json={"provider_id": "soonstudio", "task_id": "11111111-1111-4111-8111-000000000001"})
                self.assertEqual(r_rw_ok.status_code, 200)
                self.assertEqual(r_rw_ok.json()["status"], "succeeded")
                self.assertTrue(r_rw_ok.json()["videos"][0].startswith("/assets/output/soon_rw_"))

                r_rw_run = await api_client.post("/api/video-task-query", json={"provider_id": "soonstudio", "task_id": "11111111-1111-4111-8111-000000000003"})
                self.assertEqual(r_rw_run.status_code, 200)
                self.assertEqual(r_rw_run.json()["status"], "running")

                r_rw_fail = await api_client.post("/api/video-task-query", json={"provider_id": "soonstudio", "task_id": "11111111-1111-4111-8111-000000000002"})
                self.assertEqual(r_rw_fail.status_code, 200)
                self.assertEqual(r_rw_fail.json()["status"], "failed")
                self.assertIn("runware render error", r_rw_fail.json()["error"])

                r_or_ok = await api_client.post("/api/video-task-query", json={"provider_id": "soonstudio", "task_id": "gen-vid-or-ok"})
                self.assertEqual(r_or_ok.status_code, 200)
                self.assertEqual(r_or_ok.json()["status"], "succeeded")
                self.assertTrue(r_or_ok.json()["videos"][0].startswith("/assets/output/soon_or_"))

                r_or_fail = await api_client.post("/api/video-task-query", json={"provider_id": "soonstudio", "task_id": "gen-vid-or-fail"})
                self.assertEqual(r_or_fail.status_code, 200)
                self.assertEqual(r_or_fail.json()["status"], "failed")
                self.assertIn("seedance invalid frame", r_or_fail.json()["error"])

                r_grsai_ok = await api_client.post("/api/video-task-query", json={"provider_id": "grsai", "task_id": "grsai-ok-1"})
                self.assertEqual(r_grsai_ok.status_code, 200)
                self.assertEqual(r_grsai_ok.json()["status"], "succeeded")
                self.assertTrue(r_grsai_ok.json()["videos"][0].startswith("/assets/output/grsai_video_"))

                r_grsai_fail = await api_client.post("/api/video-task-query", json={"provider_id": "grsai", "task_id": "grsai-fail-1"})
                self.assertEqual(r_grsai_fail.status_code, 200)
                self.assertEqual(r_grsai_fail.json()["status"], "failed")
                self.assertIn("moderation rejected", r_grsai_fail.json()["error"])

        # 2) save_remote_video_to_output raises recoverable HTTPException when extra_headers or raise_on_error=True fails
        def auth_fail_handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(401, text="unauthorized")

        with patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(auth_fail_handler), **kw)):
            with self.assertRaises(HTTPException) as ctx_auth:
                await main.save_remote_video_to_output(
                    "https://api.soonstudio.ai/openrouter/v1/videos/gen-vid-1/content?index=0",
                    prefix="soon_or_",
                    extra_headers={"Authorization": "Bearer sk-test"},
                )
            self.assertEqual(ctx_auth.exception.status_code, 502)
            self.assertTrue(getattr(ctx_auth.exception, "recoverable", False))

            # Backwards compatible default when extra_headers is None and raise_on_error is None
            fallback = await main.save_remote_video_to_output("https://cdn.example.test/raw.mp4", prefix="vid_")
            self.assertEqual(fallback, "https://cdn.example.test/raw.mp4")

        # 3) POST /api/canvas-tasks/{task_id}/cancel cancels running async video task cleanly
        started_evt = asyncio.Event()

        async def slow_canvas_video(payload):
            started_evt.set()
            await asyncio.Event().wait()
            return {"videos": []}

        async with REAL_ASYNC_CLIENT(transport=httpx.ASGITransport(app=main.app), base_url="http://testserver") as api_client:
            with patch.object(main, "CANVAS_TASKS", {}), \
                 patch.object(main, "_CANVAS_TASK_HANDLES", {}), \
                 patch.object(main, "canvas_video", side_effect=slow_canvas_video):
                sub = await api_client.post("/api/canvas-video-tasks", json={"prompt": "cancel me", "provider_id": "soonstudio", "model": "alibaba:happywan@0"})
                tid = sub.json()["task_id"]
                await started_evt.wait()
                c_resp = await api_client.post(f"/api/canvas-tasks/{tid}/cancel")
                self.assertEqual(c_resp.status_code, 200)
                self.assertEqual(c_resp.json()["status"], "cancelled")
                g_resp = await api_client.get(f"/api/canvas-video-tasks/{tid}")
                self.assertEqual(g_resp.status_code, 200)
                self.assertEqual(g_resp.json()["status"], "cancelled")
                r_missing = await api_client.post("/api/canvas-tasks/nonexistent_id/cancel")
                self.assertEqual(r_missing.status_code, 404)

        # 4) run_canvas_video_task recoverable flag distinguishes upstream business fail vs timeout/download fail
        async def upstream_business_fail(payload):
            exc = HTTPException(status_code=502, detail="upstream rejected")
            setattr(exc, "upstream_task_id", "rw-biz-fail")
            setattr(exc, "recoverable", False)
            raise exc

        async def timeout_fail(payload):
            exc = HTTPException(status_code=504, detail="SoonStudio Runware 视频生成超时，taskUUID=rw-timeout-1")
            setattr(exc, "upstream_task_id", "rw-timeout-1")
            setattr(exc, "recoverable", True)
            raise exc

        tasks_store = {}
        with patch.object(main, "CANVAS_TASKS", tasks_store), \
             patch.object(main, "canvas_video", side_effect=upstream_business_fail):
            tasks_store["v_biz"] = {"id": "v_biz", "type": "canvas-video", "status": "queued", "stage": "queued", "upstream_task_id": "", "created_at": 0, "updated_at": 0, "result": None, "error": ""}
            await main.run_canvas_video_task("v_biz", main.CanvasVideoRequest(prompt="p", provider_id="soonstudio", model="alibaba:happywan@0"))
            self.assertEqual(tasks_store["v_biz"]["status"], "failed")
            self.assertEqual(tasks_store["v_biz"]["upstream_task_id"], "rw-biz-fail")
            self.assertFalse(tasks_store["v_biz"]["recoverable"])

        with patch.object(main, "CANVAS_TASKS", tasks_store), \
             patch.object(main, "canvas_video", side_effect=timeout_fail):
            tasks_store["v_to"] = {"id": "v_to", "type": "canvas-video", "status": "queued", "stage": "queued", "upstream_task_id": "", "created_at": 0, "updated_at": 0, "result": None, "error": ""}
            await main.run_canvas_video_task("v_to", main.CanvasVideoRequest(prompt="p", provider_id="soonstudio", model="alibaba:happywan@0"))
            self.assertEqual(tasks_store["v_to"]["status"], "failed")
            self.assertEqual(tasks_store["v_to"]["upstream_task_id"], "rw-timeout-1")
            self.assertTrue(tasks_store["v_to"]["recoverable"])

        # 5) Grsai video non-transient poll error fails fast and preserves upstream_task_id
        async def grsai_post_ok(*args, **kwargs):
            return httpx.Response(
                200,
                json={"id": "grsai-fast-fail", "status": "running"},
                request=httpx.Request("POST", "https://grsai.dakka.com.cn/v1/api/generate"),
            )

        with patch.object(main, "_is_live_scoped_http_client", return_value=True), \
             patch.object(main, "post_with_safe_proxy_fallback", side_effect=grsai_post_ok), \
             patch.object(main, "_poll_with_live_client_and_fallback", side_effect=httpx.UnsupportedProtocol("bad url")) as poll_mock:
            with self.assertRaises(httpx.UnsupportedProtocol) as grsai_ctx:
                await main.generate_grsai_video(
                    main.CanvasVideoRequest(prompt="grsai fast fail", provider_id="grsai", model="happywan"),
                    self.grsai,
                    "happywan",
                )
            self.assertEqual(poll_mock.await_count, 1)
            self.assertEqual(getattr(grsai_ctx.exception, "upstream_task_id", ""), "grsai-fast-fail")
            self.assertFalse(getattr(grsai_ctx.exception, "recoverable", True))

        # 6) generate_video_preview_image falls back cleanly to macOS qlmanage when ffmpeg is absent
        fake_vid = self.output / "sample_prev.mp4"
        fake_vid.write_bytes(DUMMY_MP4)

        def fake_qlmanage(cmd, **kwargs):
            out_idx = cmd.index("-o") + 1
            out_dir = cmd[out_idx]
            img = Image.new("RGB", (64, 48), (20, 120, 220))
            img.save(os.path.join(out_dir, "sample_prev.mp4.png"), format="PNG")
            return type("Proc", (), {"returncode": 0, "stderr": "", "stdout": ""})()

        with patch.object(main.shutil, "which", side_effect=lambda name: "/usr/bin/qlmanage" if name == "qlmanage" else None), \
             patch.object(main.sys, "platform", "darwin"), \
             patch.object(main.subprocess, "run", side_effect=fake_qlmanage):
            preview_img = main.generate_video_preview_image(str(fake_vid), 256)
            self.assertEqual(preview_img.mode, "RGB")
            self.assertEqual(preview_img.size, (64, 48))

        # 7) ic_cli video command uses async /api/canvas-video-tasks + polling + multimodal args
        import argparse
        import contextlib
        import importlib.util

        cli_path = Path(__file__).resolve().parents[1] / "ic-cli" / "ic_cli.py"
        spec = importlib.util.spec_from_file_location("ic_cli_test_mod", str(cli_path))
        ic_cli = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(ic_cli)

        seen_calls = []

        def fake_http_json(base_url, method, path, payload=None, query=None, timeout=120.0):
            seen_calls.append((method, path, payload))
            if method == "POST" and path == "/api/canvas-video-tasks":
                return {"task_id": "canvas_vid_cli_1", "status": "queued"}
            if method == "GET" and path == "/api/canvas-video-tasks/canvas_vid_cli_1":
                return {
                    "id": "canvas_vid_cli_1",
                    "status": "succeeded",
                    "upstream_task_id": "up-cli-99",
                    "result": {"videos": ["/assets/output/cli_out.mp4"], "task_id": "up-cli-99"},
                }
            raise AssertionError(f"Unexpected ic_cli http_json call: {method} {path}")

        stdout_buf = io.StringIO()
        args = argparse.Namespace(
            base_url="http://127.0.0.1:3000",
            auto_start=False,
            prompt="edit clip",
            ref=[],
            video=["/assets/input/in.mp4"],
            audio=["/assets/input/in.mp3"],
            video_input_mode="edit",
            model="bytedance/seedance-2.5-flash",
            provider="soonstudio",
            duration="auto",
            ratio="keep_ratio",
            res="720p",
            out="",
            poll_interval=0.2,
            timeout=30.0,
        )
        with patch.object(ic_cli, "ensure_server_running", return_value=None), \
             patch.object(ic_cli, "_resolve_video_candidates", return_value=[("soonstudio", "bytedance/seedance-2.5-flash")]), \
             patch.object(ic_cli, "http_json", side_effect=fake_http_json), \
             contextlib.redirect_stdout(stdout_buf):
            ic_cli.cmd_video(args)

        cli_out = json.loads(stdout_buf.getvalue())
        self.assertTrue(cli_out["ok"])
        self.assertEqual(cli_out["task_id"], "canvas_vid_cli_1")
        self.assertEqual(cli_out["upstream_task_id"], "up-cli-99")
        self.assertEqual(cli_out["url"], "/assets/output/cli_out.mp4")
        submit_payload = seen_calls[0][2]
        self.assertEqual(submit_payload["duration"], "auto")
        self.assertEqual(submit_payload["videos"], ["/assets/input/in.mp4"])
        self.assertEqual(submit_payload["audios"], ["/assets/input/in.mp3"])
        self.assertEqual(submit_payload["video_input_mode"], "edit")

        # 8) generate_soonstudio_runware_video one-shot retry without resolution on unsupported-resolution rejection
        retry_posts = []

        def retry_res_handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/runware/v1" and request.method == "POST":
                body = json.loads(request.content.decode("utf-8"))[0]
                retry_posts.append(body)
                if len(retry_posts) == 1:
                    self.assertEqual(body.get("resolution"), "1080p")
                    return httpx.Response(200, json={
                        "errors": [{
                            "code": "unsupportedParameter",
                            "message": "Unsupported use of 'resolution' parameter. This parameter is not supported for the selected model. Allowed values are: 'includeCost', 'outputQuality'.",
                        }]
                    })
                self.assertNotIn("resolution", body)
                return httpx.Response(200, json={
                    "data": [{
                        "taskType": "videoInference",
                        "taskUUID": body["taskUUID"],
                        "status": "success",
                        "videoURL": "https://cdn.example.test/rw_retry_ok.mp4",
                    }]
                })
            if request.url.host == "cdn.example.test" and request.url.path == "/rw_retry_ok.mp4":
                return httpx.Response(200, content=DUMMY_MP4, headers={"content-type": "video/mp4"})
            raise AssertionError(f"Unexpected call in retry test: {request.method} {request.url}")

        with patch.object(main, "provider_env_key_value", return_value="sk-soon-test"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(retry_res_handler), **kw)):
            retry_res = await main.generate_soonstudio_runware_video(
                main.CanvasVideoRequest(
                    prompt="kling 4.0 ref retry test",
                    provider_id="soonstudio",
                    model="klingai:kling-video@4.0",
                    resolution="1080p",
                    aspect_ratio="keep_ratio",
                    videos=["https://cdn.example.test/source.mp4"],
                ),
                self.soonstudio,
                "klingai:kling-video@4.0",
            )
        self.assertEqual(len(retry_posts), 2)
        self.assertNotEqual(retry_posts[0]["taskUUID"], retry_posts[1]["taskUUID"])
        self.assertIn("resolution", retry_posts[0])
        self.assertNotIn("resolution", retry_posts[1])
        self.assertTrue(retry_res["videos"][0].startswith("/assets/output/soon_rw_"))


if __name__ == "__main__":
    unittest.main()

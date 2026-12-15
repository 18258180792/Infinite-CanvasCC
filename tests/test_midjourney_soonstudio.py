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


def make_png_bytes(size=(16, 16), color=(120, 180, 240, 255), mode="RGBA"):
    img = Image.new(mode, size, color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def make_png_data_url(size=(16, 16), color=(120, 180, 240, 255), mode="RGBA"):
    b64 = base64.b64encode(make_png_bytes(size=size, color=color, mode=mode)).decode("ascii")
    return f"data:image/png;base64,{b64}"


def make_quadrant_grid_bytes():
    img = Image.new("RGBA", (64, 64))
    quads = [
        ((0, 0, 32, 32), (255, 0, 0, 255)),
        ((32, 0, 64, 32), (0, 255, 0, 255)),
        ((0, 32, 32, 64), (0, 0, 255, 255)),
        ((32, 32, 64, 64), (255, 255, 0, 255)),
    ]
    for box, col in quads:
        img.paste(Image.new("RGBA", (32, 32), col), box)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


class SoonStudioMidjourneyTests(unittest.IsolatedAsyncioTestCase):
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
        ]
        for p in self.patches:
            p.start()

        self.soonstudio = main.normalize_provider({
            "id": "soonstudio",
            "name": "SoonStudio",
            "base_url": "https://api.soonstudio.ai/v1",
            "protocol": "openai",
            "image_models": ["Midjourney", "gpt-image-2.6-sunburst"],
            "enabled": True,
        })
        self.apimart = main.normalize_provider({
            "id": "apimart",
            "name": "APIMart",
            "base_url": "https://api.apimart.ai/v1",
            "protocol": "apimart",
            "image_models": ["midjourney"],
            "enabled": True,
        })

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self.temp.cleanup()

    def test_soonstudio_root_headers_and_effective_speed(self):
        self.assertEqual(main.soonstudio_midjourney_root(self.soonstudio, "fast"), "https://api.soonstudio.ai/mj")
        self.assertEqual(main.soonstudio_midjourney_root(self.soonstudio, "relax"), "https://api.soonstudio.ai/mj-relax/mj")
        self.assertEqual(main.soonstudio_midjourney_root(self.soonstudio, "turbo"), "https://api.soonstudio.ai/mj-turbo/mj")

        self.assertEqual(main.midjourney_effective_speed("turbo", "8.2"), "fast")
        self.assertEqual(main.midjourney_effective_speed("turbo", "8.1"), "fast")
        self.assertEqual(main.midjourney_effective_speed("relax", "8.2"), "relax")
        self.assertEqual(main.midjourney_effective_speed("turbo", "7"), "turbo")
        self.assertEqual(main.midjourney_effective_speed("bogus", "7"), "fast")

        with patch.object(main, "provider_env_key_value", return_value="sk-soon-test"):
            headers = main.soonstudio_midjourney_headers(self.soonstudio)
        self.assertEqual(headers.get("Authorization"), "Bearer sk-soon-test")
        self.assertEqual(headers.get("x-studio-channel-group"), "default")
        self.assertEqual(headers.get("x-studio-request-model"), "Midjourney")

    def test_build_midjourney_prompt_official_params_and_dedup(self):
        final_prompt, bot = main.build_midjourney_prompt(
            prompt="futuristic tea pavilion",
            size="16:9",
            version="7",
            speed="relax",
            no_prompt="text, watermark",
            stylize=250,
            chaos=15,
            weird=100,
            iw=1.5,
            ow=200,
            sw=300,
            sv="6",
            sref_code="12345",
            sref_urls=["https://cdn.example.test/sref1.png"],
            oref_urls=["https://cdn.example.test/oref1.png"],
            has_image_prompts=True,
            quality="2",
            seed=42,
            repeat=4,
            raw_mode=True,
            tile=True,
            draft=True,
            personalization="abc123",
            mode="imagine",
        )
        self.assertEqual(bot, "MID_JOURNEY")
        for expected in (
            "futuristic tea pavilion",
            "--no text, watermark",
            "--oref https://cdn.example.test/oref1.png",
            "--ow 200",
            "--sref https://cdn.example.test/sref1.png 12345",
            "--sw 300",
            "--sv 6",
            "--ar 16:9",
            "--v 7",
            "--stylize 250",
            "--chaos 15",
            "--weird 100",
            "--iw 1.5",
            "--q 2",
            "--raw",
            "--tile",
            "--draft",
            "--seed 42",
            "--r 4",
            "--p abc123",
            "--relax",
        ):
            self.assertIn(expected, final_prompt)

        # V6.1 uses --cref and --cw instead of --oref / --ow
        v6_prompt, v6_bot = main.build_midjourney_prompt(
            prompt="editorial portrait",
            size="3:4",
            version="6.1",
            speed="turbo",
            cw=80,
            oref_urls=["https://cdn.example.test/char.png"],
            draft=True,
        )
        self.assertEqual(v6_bot, "MID_JOURNEY")
        self.assertIn("--cref https://cdn.example.test/char.png", v6_prompt)
        self.assertIn("--cw 80", v6_prompt)
        self.assertNotIn("--oref", v6_prompt)
        self.assertNotIn("--draft", v6_prompt)
        self.assertIn("--turbo", v6_prompt)

        # V8.2 supports --hd and downgrades turbo to fast
        v8_prompt, _ = main.build_midjourney_prompt(
            prompt="glass perfume bottle",
            size="1:1",
            version="8.2",
            speed="turbo",
            hd_mode="hd",
        )
        self.assertIn("--v 8.2", v8_prompt)
        self.assertIn("--hd", v8_prompt)
        self.assertIn("--fast", v8_prompt)
        self.assertNotIn("--turbo", v8_prompt)

        # Niji 7
        niji_prompt, niji_bot = main.build_midjourney_prompt(
            prompt="anime shrine",
            version="niji 7",
            speed="fast",
        )
        self.assertEqual(niji_bot, "NIJI_JOURNEY")
        self.assertIn("--niji 7", niji_prompt)

        # Manual flag deduplication
        dedup_prompt, _ = main.build_midjourney_prompt(
            prompt="ceramic cup --ar 3:2 --v 6.0 --s 500 --relax",
            size="16:9",
            version="7",
            speed="fast",
            stylize=250,
        )
        self.assertEqual(dedup_prompt.count("--ar"), 1)
        self.assertEqual(dedup_prompt.count("--v"), 1)
        self.assertEqual(dedup_prompt.count("--s"), 1)
        self.assertNotIn("--fast", dedup_prompt)

        # Shorten mode
        shorten_prompt, _ = main.build_midjourney_prompt(
            prompt="overly verbose poetic prompt",
            version="7",
            speed="relax",
            mode="shorten",
        )
        self.assertEqual(shorten_prompt, "overly verbose poetic prompt --relax")

    async def test_submit_soonstudio_modes_and_error_codes(self):
        calls = []

        def handler(request):
            body = json.loads(request.content) if request.content else {}
            calls.append((request.method, str(request.url), dict(request.headers), body))
            path = request.url.path
            if path.endswith("/submit/upload"):
                return httpx.Response(200, json={
                    "code": 1,
                    "result": [f"https://cdn.example.test/up_{len(calls)}.png"],
                })
            if path.endswith("/submit/imagine") and "modal_trigger" in body.get("prompt", ""):
                return httpx.Response(200, json={"code": 21, "result": "mj-modal-1", "description": "need modal"})
            if path.endswith("/submit/imagine") and "queue_full" in body.get("prompt", ""):
                return httpx.Response(200, json={"code": 23, "description": "queue full"})
            if path.endswith("/submit/imagine") and "banned_word" in body.get("prompt", ""):
                return httpx.Response(200, json={"code": 24, "description": "sensitive word"})
            return httpx.Response(200, json={"code": 1, "result": f"task-{len(calls)}", "description": "ok"})

        data_png = make_png_data_url()
        with patch.object(main, "load_api_providers", return_value=[self.soonstudio, self.apimart]), \
             patch.object(main, "provider_env_key_value", return_value="sk-soon-test"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            # Imagine with sref_images & oref_images uploads first via /mj/submit/upload
            res_imagine = await main.submit_midjourney(main.MidjourneySubmitRequest(
                provider_id="soonstudio",
                mode="imagine",
                prompt="studio watch",
                size="4:5",
                version="7",
                speed="fast",
                reference_images=[{"url": data_png, "name": "ref.png", "kind": "image"}],
                sref_images=[{"url": data_png, "name": "sref.png", "kind": "image"}],
                oref_images=[{"url": data_png, "name": "oref.png", "kind": "image"}],
                stylize=200,
            ))
            self.assertEqual(res_imagine["status"], "queued")
            self.assertEqual(res_imagine["speed"], "fast")
            upload_calls = [c for c in calls if c[1].endswith("/submit/upload")]
            self.assertEqual(len(upload_calls), 2)
            imagine_call = [c for c in calls if c[1].endswith("/submit/imagine")][-1]
            self.assertEqual(imagine_call[1], "https://api.soonstudio.ai/mj/submit/imagine")
            self.assertEqual(imagine_call[2].get("x-studio-request-model"), "Midjourney")
            self.assertNotIn("model", imagine_call[3])
            self.assertIn("--sref https://cdn.example.test/up_1.png", imagine_call[3]["prompt"])
            self.assertIn("--oref https://cdn.example.test/up_2.png", imagine_call[3]["prompt"])

            # Blend with speed=relax -> /mj-relax/mj/submit/blend
            res_blend = await main.submit_midjourney(main.MidjourneySubmitRequest(
                provider_id="soonstudio",
                mode="blend",
                speed="relax",
                dimensions="PORTRAIT",
                reference_images=[
                    {"url": data_png, "name": "a.png", "kind": "image"},
                    {"url": data_png, "name": "b.png", "kind": "image"},
                ],
            ))
            self.assertEqual(res_blend["mode"], "blend")
            self.assertTrue(calls[-1][1].endswith("/mj-relax/mj/submit/blend"))
            self.assertEqual(calls[-1][3]["dimensions"], "PORTRAIT")

            # Describe
            await main.submit_midjourney(main.MidjourneySubmitRequest(
                provider_id="soonstudio",
                mode="describe",
                reference_images=[{"url": data_png, "name": "d.png", "kind": "image"}],
            ))
            self.assertTrue(calls[-1][1].endswith("/mj/submit/describe"))

            # Shorten
            await main.submit_midjourney(main.MidjourneySubmitRequest(
                provider_id="soonstudio",
                mode="shorten",
                prompt="many redundant words in scenic view",
                speed="fast",
            ))
            self.assertTrue(calls[-1][1].endswith("/mj/submit/shorten"))

            # Edits
            await main.submit_midjourney(main.MidjourneySubmitRequest(
                provider_id="soonstudio",
                mode="edits",
                prompt="make sky golden",
                reference_images=[{"url": data_png, "name": "e.png", "kind": "image"}],
            ))
            self.assertTrue(calls[-1][1].endswith("/mj/submit/edits"))

            # Code 21 modal
            res_modal = await main.submit_midjourney(main.MidjourneySubmitRequest(
                provider_id="soonstudio",
                mode="imagine",
                prompt="modal_trigger",
            ))
            self.assertTrue(res_modal["needs_modal"])
            self.assertEqual(res_modal["status"], "modal")
            self.assertEqual(res_modal["task_id"], "mj-modal-1")

            # Code 23 queue full -> 429
            with self.assertRaises(HTTPException) as ctx23:
                await main.submit_midjourney(main.MidjourneySubmitRequest(
                    provider_id="soonstudio",
                    mode="imagine",
                    prompt="queue_full",
                ))
            self.assertEqual(ctx23.exception.status_code, 429)

            # Code 24 content violation -> 400
            with self.assertRaises(HTTPException) as ctx24:
                await main.submit_midjourney(main.MidjourneySubmitRequest(
                    provider_id="soonstudio",
                    mode="imagine",
                    prompt="banned_word",
                ))
            self.assertEqual(ctx24.exception.status_code, 400)

    async def test_actions_modal_fetch_seed_and_split_grid(self):
        png_bytes = make_png_bytes((32, 32), (80, 140, 200, 255))
        calls = []

        def handler(request):
            body = json.loads(request.content) if request.content else {}
            calls.append((request.method, str(request.url), body))
            path = request.url.path
            if path.endswith("/submit/action"):
                if "Inpaint" in body.get("customId", ""):
                    return httpx.Response(200, json={"code": 21, "result": "mj-inpaint-modal", "description": "modal required"})
                return httpx.Response(200, json={"code": 1, "result": "mj-act-2"})
            if path.endswith("/submit/modal"):
                return httpx.Response(200, json={"code": 1, "result": "mj-modal-done-task"})
            if path.endswith("/mj/task/task-prog/fetch"):
                return httpx.Response(200, json={"id": "task-prog", "status": "IN_PROGRESS", "progress": "45%"})
            if path.endswith("/mj/task/task-done/fetch"):
                return httpx.Response(200, json={
                    "id": "task-done",
                    "status": "SUCCESS",
                    "progress": "100%",
                    "action": "IMAGINE",
                    "promptEn": "ceramic vase --ar 1:1 --v 7",
                    "imageUrl": "https://cdn.example.test/mj_grid.png",
                    "buttons": [
                        {"customId": "MJ::JOB::upsample::1::abc", "label": "U1", "emoji": ""},
                        {"customId": "MJ::Inpaint::1::abc::SOLO", "label": "Vary (Region)", "emoji": "🖌️"},
                    ],
                })
            if path.endswith("/mj/task/task-desc/fetch"):
                return httpx.Response(200, json={
                    "id": "task-desc",
                    "status": "SUCCESS",
                    "action": "DESCRIBE",
                    "promptEn": "1. minimalist ceramic\n2. warm stoneware",
                })
            if path.endswith("/mj/task/task-fail/fetch"):
                return httpx.Response(200, json={"id": "task-fail", "status": "FAILURE", "failReason": "blocked by filter"})
            if path.endswith("/mj/task/task-done/image-seed"):
                return httpx.Response(200, json={"code": 1, "result": "123456789"})
            if str(request.url) == "https://cdn.example.test/mj_grid.png":
                return httpx.Response(200, content=png_bytes, headers={"Content-Type": "image/png"})
            return httpx.Response(404, json={"message": "unexpected"})

        with patch.object(main, "load_api_providers", return_value=[self.soonstudio, self.apimart]), \
             patch.object(main, "provider_env_key_value", return_value="sk-soon-test"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            # Missing custom_id rejected on SoonStudio
            with self.assertRaises(HTTPException) as missing_err:
                await main.submit_midjourney_action(main.MidjourneyActionRequest(
                    provider_id="soonstudio",
                    task_id="task-done",
                    action="upscale",
                    index=1,
                ))
            self.assertEqual(missing_err.exception.status_code, 400)

            # Valid customId -> forwards to /mj-relax/mj/submit/action
            act_ok = await main.submit_midjourney_action(main.MidjourneyActionRequest(
                provider_id="soonstudio",
                task_id="task-done",
                action="upscale",
                speed="relax",
                custom_id="MJ::JOB::upsample::1::abc",
            ))
            self.assertEqual(act_ok["task_id"], "mj-act-2")
            self.assertEqual(calls[-1][1], "https://api.soonstudio.ai/mj-relax/mj/submit/action")
            self.assertEqual(calls[-1][2], {"taskId": "task-done", "customId": "MJ::JOB::upsample::1::abc"})

            # Action triggering modal code=21
            act_modal = await main.submit_midjourney_action(main.MidjourneyActionRequest(
                provider_id="soonstudio",
                task_id="task-done",
                action="inpaint",
                speed="fast",
                custom_id="MJ::Inpaint::1::abc::SOLO",
            ))
            self.assertTrue(act_modal["needs_modal"])
            self.assertEqual(act_modal["task_id"], "mj-inpaint-modal")

            # Modal submission converts white-on-black mask to inverted alpha PNG
            mask_img = Image.new("RGBA", (8, 8), (0, 0, 0, 255))
            mask_img.putpixel((2, 2), (255, 255, 255, 255))
            mbuf = io.BytesIO()
            mask_img.save(mbuf, format="PNG")
            mask_b64 = "data:image/png;base64," + base64.b64encode(mbuf.getvalue()).decode("ascii")
            modal_res = await main.submit_midjourney_modal(main.MidjourneyModalRequest(
                provider_id="soonstudio",
                task_id="mj-inpaint-modal",
                prompt="add ceramic lid",
                speed="fast",
                mask_image={"url": mask_b64, "name": "mask.png", "kind": "image"},
            ))
            self.assertEqual(modal_res["task_id"], "mj-modal-done-task")
            modal_body = calls[-1][2]
            self.assertTrue(modal_body["maskBase64"].startswith("data:image/png;base64,"))
            decoded_mask = Image.open(io.BytesIO(base64.b64decode(modal_body["maskBase64"].split(",", 1)[1])))
            self.assertEqual(decoded_mask.getpixel((2, 2))[3], 0)
            self.assertEqual(decoded_mask.getpixel((0, 0))[3], 255)

            # Task polling states
            prog = await main.get_midjourney_task("task-prog", provider_id="soonstudio", speed="fast")
            self.assertEqual(prog["status"], "running")
            self.assertEqual(prog["progress"], "45%")

            done = await main.get_midjourney_task("task-done", provider_id="soonstudio", speed="fast")
            self.assertEqual(done["status"], "succeeded")
            self.assertEqual(len(done["images"]), 1)
            self.assertTrue(done["images"][0].startswith("/assets/output/"), f"Unexpected URL: {done['images'][0]}")
            self.assertTrue(Path(main.output_file_from_url(done["images"][0])).is_file())
            self.assertEqual(len(done["buttons"]), 2)
            self.assertEqual(done["image_items"][0]["mj_task_id"], "task-done")

            desc = await main.get_midjourney_task("task-desc", provider_id="soonstudio", speed="fast")
            self.assertEqual(desc["status"], "succeeded")
            self.assertIn("minimalist ceramic", desc["text"])

            fail = await main.get_midjourney_task("task-fail", provider_id="soonstudio", speed="fast")
            self.assertEqual(fail["status"], "failed")
            self.assertIn("blocked", fail["error"])

            # Image seed
            seed_res = await main.get_midjourney_task_seed("task-done", provider_id="soonstudio", speed="fast")
            self.assertEqual(seed_res["seed"], "123456789")

        # Split 2x2 grid locally
        grid_path = self.output / "test_grid.png"
        grid_path.write_bytes(make_quadrant_grid_bytes())
        split_res = await main.split_midjourney_grid(main.MidjourneySplitGridRequest(
            url="/output/test_grid.png",
            prompt="quad test",
        ))
        self.assertEqual(len(split_res["images"]), 4)
        expected_colors = [(255, 0, 0, 255), (0, 255, 0, 255), (0, 0, 255, 255), (255, 255, 0, 255)]
        for url, col in zip(split_res["images"], expected_colors):
            local_tile = Path(main.output_file_from_url(url))
            self.assertTrue(local_tile.is_file())
            with Image.open(local_tile) as tile:
                self.assertEqual(tile.size, (32, 32))
                self.assertEqual(tile.convert("RGBA").getpixel((5, 5)), col)

    async def test_generate_ai_image_routes_soonstudio_midjourney_and_apimart_compat(self):
        png_bytes = make_png_bytes((16, 16), (20, 200, 120, 255))
        calls = []

        def handler(request):
            body = json.loads(request.content) if request.content else {}
            calls.append((request.method, str(request.url), body))
            if str(request.url) == "https://api.soonstudio.ai/mj/submit/imagine":
                return httpx.Response(200, json={"code": 1, "result": "mj-gen-1"})
            if str(request.url) == "https://api.soonstudio.ai/mj/task/mj-gen-1/fetch":
                return httpx.Response(200, json={
                    "id": "mj-gen-1",
                    "status": "SUCCESS",
                    "imageUrl": "https://cdn.example.test/mj_gen_1.png",
                })
            if str(request.url) == "https://cdn.example.test/mj_gen_1.png":
                return httpx.Response(200, content=png_bytes, headers={"Content-Type": "image/png"})
            if str(request.url) == "https://api.apimart.ai/v1/midjourney/generations":
                return httpx.Response(200, json={"data": {"task_id": "apimart-task-9", "status": "queued"}})
            return httpx.Response(404, json={"message": "not found"})

        async def fast_sleep(_delay):
            return None

        with patch.object(main, "load_api_providers", return_value=[self.soonstudio, self.apimart]), \
             patch.object(main, "provider_env_key_value", return_value="sk-test"), \
             patch.object(main.asyncio, "sleep", side_effect=fast_sleep), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            img_ref, raw = await main.generate_ai_image(
                "cat portrait", "1024x1024", "auto", "Midjourney", [], "soonstudio", aspect_ratio="16:9"
            )
            self.assertEqual(img_ref["type"], "url")
            self.assertTrue(img_ref["value"].startswith("/assets/output/"), f"Unexpected URL: {img_ref['value']}")
            self.assertTrue(Path(main.output_file_from_url(img_ref["value"])).is_file())
            self.assertEqual(raw["id"], "mj-gen-1")
            submit_call = next(c for c in calls if c[1].endswith("/mj/submit/imagine"))
            self.assertIn("--ar 16:9", submit_call[2]["prompt"])

            apimart_res = await main.submit_midjourney(main.MidjourneySubmitRequest(
                provider_id="apimart",
                mode="imagine",
                prompt="apimart retro lamp",
                size="3:2",
                speed="relax",
                version="6.1",
            ))
            self.assertEqual(apimart_res["task_id"], "apimart-task-9")
            self.assertEqual(calls[-1][1], "https://api.apimart.ai/v1/midjourney/generations")


if __name__ == "__main__":
    unittest.main()

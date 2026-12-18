import base64
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


REAL_ASYNC_CLIENT = httpx.AsyncClient
SVG_BYTES = (
    b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240">'
    b'<rect width="320" height="240" fill="#111"/>'
    b'<circle cx="160" cy="120" r="80" fill="#f59e0b"/>'
    b'<text x="160" y="128" text-anchor="middle" fill="#fff">Vector Output</text>'
    b'</svg>'
)


def make_animated_gif_bytes():
    frames = [Image.new("RGB", (24, 24), color) for color in ((255, 0, 0), (0, 255, 0), (0, 0, 255))]
    buf = io.BytesIO()
    frames[0].save(buf, format="GIF", save_all=True, append_images=frames[1:], duration=100, loop=0)
    return buf.getvalue()


class OutputFormatSupportTests(unittest.IsolatedAsyncioTestCase):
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

        self.grsai = main.normalize_provider({
            "id": "grsai",
            "name": "Grsai API",
            "base_url": "https://grsai.dakka.com.cn",
            "protocol": "openai",
            "image_request_mode": "grsai",
        })
        self.soonstudio = main.normalize_provider({
            "id": "soonstudio",
            "name": "SoonStudio",
            "base_url": "https://api.soonstudio.ai/v1",
            "protocol": "openai",
            "image_request_mode": "openai",
        })

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self.temp.cleanup()

    async def test_grsai_output_format_matrix(self):
        captured = []

        def handler(request):
            captured.append(json.loads(request.content))
            return httpx.Response(200, json={
                "id": "task-1",
                "status": "succeeded",
                "results": [{"url": "https://cdn.example.test/out.gif"}],
            })

        with patch.object(main, "get_api_provider", return_value=self.grsai), \
             patch.object(main, "provider_env_key_value", return_value="sk-test"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            # gpt-image-2.6 supports png/gif/svg
            await main.generate_ai_image("logo", "1024x1024", "auto", "gpt-image-2.6", [], "grsai", output_format="svg")
            # gpt-image-2.6-sunburst supports png/gif, NOT svg
            await main.generate_ai_image("anim", "1024x1024", "high", "gpt-image-2.6-sunburst", [], "grsai", output_format="gif")
            await main.generate_ai_image("bad", "1024x1024", "high", "gpt-image-2.6-sunburst", [], "grsai", output_format="svg")
            # gpt-image-2.6-flare supports png/gif, NOT svg
            await main.generate_ai_image("flare", "1024x1024", "medium", "gpt-image-2.6-flare", [], "grsai", output_format="gif")
            # other models omit outputFormat
            await main.generate_ai_image("nano", "1024x1024", "auto", "nano-banana-2", [], "grsai", output_format="gif")
            await main.generate_ai_image("old", "1024x1024", "high", "gpt-image-2.5-sunburst", [], "grsai", output_format="gif")

        self.assertEqual(captured[0].get("outputFormat"), "svg")
        self.assertEqual(captured[1].get("outputFormat"), "gif")
        self.assertNotIn("outputFormat", captured[2])
        self.assertEqual(captured[3].get("outputFormat"), "gif")
        self.assertNotIn("outputFormat", captured[4])
        self.assertNotIn("outputFormat", captured[5])

    async def test_soonstudio_sunburst_t2i_and_i2i_formats_and_gif_params(self):
        requests_seen = []

        def handler(request):
            requests_seen.append(request)
            return httpx.Response(200, json={"data": [{"url": "https://cdn.example.test/out.gif"}]})

        ref_path = self.output / "ref.png"
        Image.new("RGB", (32, 32), (10, 20, 30)).save(ref_path, format="PNG")

        with patch.object(main, "get_api_provider", return_value=self.soonstudio), \
             patch.object(main, "provider_env_key_value", return_value="sk-soon"), \
             patch.object(main, "output_file_from_url", return_value=str(ref_path)), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            # T2I GIF with clamping & rounding (frame_count 99 -> 16, duration 124 -> 120)
            await main.generate_ai_image(
                "dance", "1024x1024", "high", "gpt-image-2.6-sunburst", [], "soonstudio",
                output_format="gif", frame_count=99, frame_duration_ms=124,
            )
            # T2I SVG sets n=1 and omits GIF params
            await main.generate_ai_image(
                "vector icon", "1024x1024", "auto", "gpt-image-2.6-sunburst", [], "soonstudio",
                output_format="svg", frame_count=10, frame_duration_ms=200,
            )
            # T2I WEBP
            await main.generate_ai_image(
                "photo", "1024x1024", "auto", "gpt-image-2.6-flare", [], "soonstudio",
                output_format="webp",
            )
            # I2I multipart edits with GIF params
            await main.generate_ai_image(
                "animate", "1024x1024", "high", "gpt-image-2.6-sunburst",
                [{"url": "/assets/output/ref.png"}], "soonstudio",
                output_format="gif", frame_count=12, frame_duration_ms=155,
            )

        t2i_gif = json.loads(requests_seen[0].content)
        self.assertEqual(requests_seen[0].url.path, "/v1/images/generations")
        self.assertEqual(t2i_gif["output_format"], "gif")
        self.assertEqual(t2i_gif["frame_count"], 16)
        self.assertEqual(t2i_gif["frame_duration_ms"], 120)

        t2i_svg = json.loads(requests_seen[1].content)
        self.assertEqual(t2i_svg["output_format"], "svg")
        self.assertEqual(t2i_svg["n"], 1)
        self.assertNotIn("frame_count", t2i_svg)

        t2i_webp = json.loads(requests_seen[2].content)
        self.assertEqual(t2i_webp["output_format"], "webp")

        i2i_req = requests_seen[3]
        self.assertEqual(i2i_req.url.path, "/v1/images/edits")
        raw_body = i2i_req.content.decode("latin1")
        self.assertIn('name="output_format"\r\n\r\ngif', raw_body)
        self.assertIn('name="frame_count"\r\n\r\n12', raw_body)
        self.assertIn('name="frame_duration_ms"\r\n\r\n160', raw_body)

    async def test_soonstudio_gpt26_ratio_allows_gif_64_frames_and_rejects_svg(self):
        captured = []

        def handler(request):
            captured.append(json.loads(request.content))
            return httpx.Response(200, json={"data": [{"url": "https://cdn.example.test/out.gif"}]})

        with patch.object(main, "get_api_provider", return_value=self.soonstudio), \
             patch.object(main, "provider_env_key_value", return_value="sk-soon"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            await main.generate_ai_image(
                "spin", "1024x1024", "auto", "gpt-image-2.6", [], "soonstudio",
                output_format="gif", frame_count=48, frame_duration_ms=250,
            )
            await main.generate_ai_image(
                "vector", "1024x1024", "auto", "gpt-image-2.6", [], "soonstudio",
                output_format="svg",
            )

        self.assertEqual(captured[0]["output_format"], "gif")
        self.assertEqual(captured[0]["frame_count"], 48)
        self.assertEqual(captured[0]["frame_duration_ms"], 250)
        self.assertNotIn("output_format", captured[1])

    async def test_svg_and_animated_gif_saving_meta_preview_and_localization(self):
        self.assertTrue(main.looks_like_generated_image_url("https://cdn.example.test/vector.svg"))
        b64_svg = base64.b64encode(SVG_BYTES).decode("ascii")
        self.assertTrue(main.looks_like_image_base64(b64_svg))

        saved_svg_url = await main.save_ai_image_to_output(
            {"type": "b64", "value": b64_svg, "mime_type": "image/svg+xml"},
            name_stem="vec_test",
        )
        self.assertTrue(saved_svg_url.endswith(".svg"))
        meta = main.image_output_meta(saved_svg_url)
        self.assertEqual((meta["natural_w"], meta["natural_h"]), (320, 240))

        svg_path = self.output / Path(saved_svg_url).name
        prev_path, prev_mime = main.build_media_preview_file(str(svg_path), 512)
        self.assertEqual(prev_path, str(svg_path))
        self.assertEqual(prev_mime, "image/svg+xml")

        inline_svg = "data:image/svg+xml;base64," + b64_svg
        loc_url, lw, lh = await main.localize_canvas_image_url(inline_svg)
        self.assertTrue(loc_url.endswith(".svg"))
        self.assertEqual((lw, lh), (320, 240))

        gif_bytes = make_animated_gif_bytes()
        gif_url = await main.save_ai_image_to_output(
            {"type": "b64", "value": base64.b64encode(gif_bytes).decode("ascii"), "mime_type": "image/gif"},
            name_stem="anim_test",
        )
        self.assertTrue(gif_url.endswith(".gif"))
        gif_path = self.output / Path(gif_url).name
        gif_prev_path, gif_prev_mime = main.build_media_preview_file(str(gif_path), 512)
        self.assertEqual(gif_prev_path, str(gif_path))
        self.assertEqual(gif_prev_mime, "image/gif")

    async def test_image_params_endpoint_includes_output_format(self):
        with patch.object(main, "load_api_providers", return_value=[self.grsai, self.soonstudio]):
            res_grsai = await main.image_params(provider_id="grsai", model="gpt-image-2.6-sunburst")
            res_soon = await main.image_params(provider_id="soonstudio", model="gpt-image-2.6-sunburst")
            res_other = await main.image_params(provider_id="grsai", model="nano-banana-2")

        grsai_field = next((f for f in res_grsai["fields"] if f["key"] == "output_format"), None)
        soon_field = next((f for f in res_soon["fields"] if f["key"] == "output_format"), None)
        other_field = next((f for f in res_other["fields"] if f["key"] == "output_format"), None)
        self.assertEqual([o["value"] for o in grsai_field["options"]], ["png", "gif"])
        self.assertEqual([o["value"] for o in soon_field["options"]], ["png", "jpeg", "webp", "gif", "svg"])
        self.assertIsNone(other_field)

    async def test_grsai_nano_banana_3_aspect_ratios_and_params(self):
        captured = []

        def handler(request):
            captured.append(json.loads(request.content))
            return httpx.Response(200, json={
                "id": "nb3-grsai-1",
                "status": "succeeded",
                "results": [{"url": "https://cdn.example.test/nb3.png"}],
            })

        with patch.object(main, "get_api_provider", return_value=self.grsai), \
             patch.object(main, "provider_env_key_value", return_value="sk-test"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            await main.generate_ai_image(
                "panoramic shot", "1024x1024", "high", "nano-banana-3", [], "grsai",
                aspect_ratio="8:1", resolution="4k", output_format="svg",
            )

        self.assertEqual(captured[0]["model"], "nano-banana-3")
        self.assertEqual(captured[0]["aspectRatio"], "8:1")
        self.assertEqual(captured[0]["imageSize"], "4K")
        self.assertNotIn("outputFormat", captured[0])

    async def test_soonstudio_gemini_nano_banana_3_t2i_and_i2i(self):
        requests_seen = []

        def handler(request):
            requests_seen.append(request)
            return httpx.Response(200, json={"data": [{"url": "https://cdn.example.test/nb3-out.svg"}]})

        ref_path = self.output / "nb3_ref.png"
        Image.new("RGB", (32, 32), (10, 20, 30)).save(ref_path, format="PNG")

        with patch.object(main, "get_api_provider", return_value=self.soonstudio), \
             patch.object(main, "provider_env_key_value", return_value="sk-soon"), \
             patch.object(main, "output_file_from_url", return_value=str(ref_path)), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)):
            # T2I: 8K + svg, quality omitted, exact pixel size
            await main.generate_ai_image(
                "layered vector logo", "8192x8192", "high", "gemini-nano-banana-3", [], "soonstudio",
                aspect_ratio="1:4", resolution="8k", output_format="svg",
            )
            # T2I: unsupported gif is stripped, exact pixel size
            await main.generate_ai_image(
                "poster", "1024x1024", "high", "gemini-nano-banana-3", [], "soonstudio",
                aspect_ratio="1:1", resolution="2k", output_format="gif",
            )
            # T2I: size="auto" resolves to exact pixel size instead of "auto"
            await main.generate_ai_image(
                "landscape", "auto", "high", "gemini-nano-banana-3", [], "soonstudio",
                aspect_ratio="16:9", resolution="2k",
            )
            # I2I: JSON /v1/images/edits?async=true with image[] array and exact pixel size
            await main.generate_ai_image(
                "edit subject", "2048x2048", "high", "gemini-nano-banana-3",
                [{"url": "/assets/output/nb3_ref.png"}], "soonstudio",
                aspect_ratio="4:1", resolution="4k", output_format="webp",
            )

        t2i_svg = json.loads(requests_seen[0].content)
        self.assertEqual(requests_seen[0].url.path, "/v1/images/generations")
        self.assertEqual(requests_seen[0].url.params["async"], "true")
        self.assertEqual(t2i_svg["model"], "gemini-nano-banana-3")
        self.assertEqual(t2i_svg["n"], 1)
        self.assertEqual(t2i_svg["aspect_ratio"], "1:4")
        self.assertEqual(t2i_svg["image_size"], "8K")
        self.assertEqual(t2i_svg["size"], "4096x16384")
        self.assertEqual(t2i_svg["response_format"], "url")
        self.assertEqual(t2i_svg["output_format"], "svg")
        self.assertNotIn("quality", t2i_svg)

        t2i_gif_stripped = json.loads(requests_seen[1].content)
        self.assertEqual(t2i_gif_stripped["image_size"], "2K")
        self.assertEqual(t2i_gif_stripped["size"], "2048x2048")
        self.assertNotIn("output_format", t2i_gif_stripped)

        t2i_auto = json.loads(requests_seen[2].content)
        self.assertEqual(t2i_auto["size"], "2752x1536")
        self.assertEqual(t2i_auto["aspect_ratio"], "16:9")
        self.assertEqual(t2i_auto["image_size"], "2K")

        i2i_req = requests_seen[3]
        self.assertEqual(i2i_req.url.path, "/v1/images/edits")
        self.assertEqual(i2i_req.url.params["async"], "true")
        self.assertEqual(i2i_req.headers.get("content-type"), "application/json")
        i2i_body = json.loads(i2i_req.content)
        self.assertEqual(i2i_body["aspect_ratio"], "4:1")
        self.assertEqual(i2i_body["image_size"], "4K")
        self.assertEqual(i2i_body["size"], "8192x2048")
        self.assertEqual(i2i_body["output_format"], "webp")
        self.assertEqual(i2i_body["response_format"], "url")
        self.assertIsInstance(i2i_body["image"], list)
        self.assertEqual(len(i2i_body["image"]), 1)
        self.assertTrue(i2i_body["image"][0].startswith("data:image/"))
        self.assertNotIn("quality", i2i_body)

        with patch.object(main, "load_api_providers", return_value=[self.grsai, self.soonstudio]):
            params_soon = await main.image_params(provider_id="soonstudio", model="gemini-nano-banana-3")
        size_field = next(f for f in params_soon["fields"] if f["key"] == "size")
        fmt_field = next(f for f in params_soon["fields"] if f["key"] == "output_format")
        refs_field = next(f for f in params_soon["fields"] if f["key"] == "reference_images")
        qual_field = next((f for f in params_soon["fields"] if f["key"] == "quality"), None)
        self.assertEqual([r["value"] for r in size_field["resolutions"]], ["1k", "2k", "4k", "8k"])
        self.assertEqual([o["value"] for o in fmt_field["options"]], ["png", "jpeg", "webp", "svg"])
        self.assertEqual(refs_field["max"], 14)
        self.assertIsNone(qual_field)


if __name__ == "__main__":
    unittest.main()

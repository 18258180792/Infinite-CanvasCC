import asyncio
import gc
import inspect
import json
import logging
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


REAL_ASYNC_CLIENT = httpx.AsyncClient


class Reliability20261218Tests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = self._tmp.name
        self.data_dir = os.path.join(self.root, "data")
        self.assets_dir = os.path.join(self.root, "assets")
        self.output_dir = os.path.join(self.root, "output")
        self.output_sub_dir = os.path.join(self.assets_dir, "output")
        self.workflow_dir = os.path.join(self.root, "workflows")
        for d in (self.data_dir, self.assets_dir, self.output_dir, self.output_sub_dir, self.workflow_dir):
            os.makedirs(d, exist_ok=True)
        self.history_file = os.path.join(self.root, "history.json")
        self.storage_settings_file = os.path.join(self.data_dir, "storage_settings.json")
        with open(self.history_file, "w", encoding="utf-8") as f:
            json.dump([], f)
        self._patches = [
            patch.object(main, "DATA_DIR", self.data_dir),
            patch.object(main, "ASSETS_DIR", self.assets_dir),
            patch.object(main, "OUTPUT_DIR", self.output_dir),
            patch.object(main, "OUTPUT_OUTPUT_DIR", self.output_sub_dir),
            patch.object(main, "WORKFLOW_DIR", self.workflow_dir),
            patch.object(main, "HISTORY_FILE", self.history_file),
            patch.object(main, "STORAGE_SETTINGS_FILE", self.storage_settings_file),
            patch.object(main, "_HISTORY_MEM_CACHE", {"path": "", "mtime_ns": None, "size": None, "items": None}),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self):
        for p in reversed(self._patches):
            p.stop()
        self._tmp.cleanup()

    def test_canvas_lock_weak_value_preserves_held_locks_and_gcs_unused(self):
        main._CANVAS_MUTATE_LOCKS.clear()
        held = [main._get_canvas_lock(f"c_{i}") for i in range(600)]
        self.assertEqual(len(main._CANVAS_MUTATE_LOCKS), 600)
        # Held locks must never be evicted
        self.assertIs(main._get_canvas_lock("c_0"), held[0])
        self.assertIs(main._get_canvas_lock("c_599"), held[599])
        held.clear()
        gc.collect()
        self.assertLess(len(main._CANVAS_MUTATE_LOCKS), 10)

    def test_logging_is_isolated_under_tests_and_not_pointing_to_prod_log(self):
        prod_log = os.path.abspath(main.LOG_FILE)
        resolved = os.path.abspath(main.configure_file_logging())
        self.assertNotEqual(resolved, prod_log)
        self.assertTrue(resolved.startswith(os.path.abspath(tempfile.gettempdir())))
        handlers = [
            os.path.abspath(getattr(h, "baseFilename", "") or "")
            for h in logging.getLogger().handlers
            if isinstance(h, logging.handlers.RotatingFileHandler)
        ]
        self.assertNotIn(prod_log, handlers)

    def test_atomic_write_json_for_storage_settings_and_workflow_config(self):
        with patch.object(main, "_atomic_write_json", wraps=main._atomic_write_json) as atomic_spy:
            res = main.save_storage_settings({
                "upload": os.path.join(self.assets_dir, "input"),
                "generated": self.output_sub_dir,
                "local": os.path.join(self.assets_dir, "uploads"),
            })
            self.assertIn("dirs", res)
            self.assertTrue(os.path.isfile(self.storage_settings_file))
            self.assertEqual(atomic_spy.call_count, 1)

            wf_path = os.path.join(self.workflow_dir, "demo.json")
            with open(wf_path, "w", encoding="utf-8") as f:
                json.dump({"1": {"class_type": "KSampler", "inputs": {}}}, f)
            cfg_res = main.save_workflow_config("demo.json", main.WorkflowConfig(title="Demo", fields=[]))
            self.assertEqual(cfg_res["config"]["title"], "Demo")
            self.assertTrue(os.path.isfile(main.workflow_config_path("demo.json")))
            self.assertEqual(atomic_spy.call_count, 2)

    def test_prune_missing_history_references_removes_dead_local_files_only(self):
        alive_path = os.path.join(self.output_sub_dir, "alive.png")
        with open(alive_path, "wb") as f:
            f.write(b"\x89PNG\r\n\x1a\n")

        sample_history = [
            {
                "timestamp": 100.0,
                "images": ["/assets/output/soon_rw_missing.png"],
                "outputs": ["/assets/output/soon_rw_missing.png"],
                "items": [{"url": "/assets/output/soon_rw_missing.png", "kind": "image"}],
            },
            {
                "timestamp": 200.0,
                "images": ["/assets/output/alive.png", "/assets/output/soon_rw_gone2.png"],
                "outputs": ["/assets/output/alive.png"],
                "items": [{"url": "/assets/output/alive.png", "kind": "image"}],
            },
            {
                "timestamp": 300.0,
                "images": ["https://cdn.example.test/remote.png"],
                "outputs": ["https://cdn.example.test/remote.png"],
                "items": [{"url": "https://cdn.example.test/remote.png", "kind": "image"}],
            },
        ]
        with open(self.history_file, "w", encoding="utf-8") as f:
            json.dump(sample_history, f)

        summary = main.prune_missing_history_references()
        self.assertEqual(summary["removed_entries"], 1)
        self.assertGreaterEqual(summary["removed_refs"], 4)

        with open(self.history_file, "r", encoding="utf-8") as f:
            remaining = json.load(f)
        self.assertEqual(len(remaining), 2)
        self.assertEqual(remaining[0]["images"], ["/assets/output/alive.png"])
        self.assertEqual(remaining[1]["images"], ["https://cdn.example.test/remote.png"])

    async def test_generate_and_run_workflow_are_async_and_nonblocking(self):
        self.assertTrue(inspect.iscoroutinefunction(main.generate))
        self.assertTrue(inspect.iscoroutinefunction(main.run_workflow))

        wf_path = os.path.join(self.workflow_dir, "unit_async.json")
        with open(wf_path, "w", encoding="utf-8") as f:
            json.dump({"23": {"class_type": "CLIPTextEncode", "inputs": {"text": ""}}}, f)

        polls = {"count": 0}

        def handler(request: httpx.Request) -> httpx.Response:
            if request.method == "POST" and request.url.path == "/prompt":
                return httpx.Response(200, json={"prompt_id": "pid-async-1"})
            if request.method == "GET" and request.url.path == "/history/pid-async-1":
                polls["count"] += 1
                if polls["count"] < 2:
                    return httpx.Response(200, json={})
                return httpx.Response(200, json={"pid-async-1": {"outputs": {}}})
            raise AssertionError(f"Unexpected request: {request.method} {request.url}")

        async def noop_sleep(*_args, **_kwargs):
            return None

        with patch.object(main, "collect_required_comfy_media", return_value=[]), \
             patch.object(main, "reserve_best_backend", return_value="127.0.0.1:8188"), \
             patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kw)), \
             patch.object(main.asyncio, "sleep", side_effect=noop_sleep), \
             patch.object(main.time, "sleep", side_effect=AssertionError("generate must not call blocking time.sleep")), \
             patch.object(main.manager, "broadcast_new_image", return_value=None):
            req = main.GenerateRequest(workflow_json="unit_async.json", prompt="hello", params={}, client_id="c-async")
            res = await main.generate(req)

        self.assertEqual(res.get("prompt_id"), "pid-async-1")
        self.assertEqual(polls["count"], 2)


if __name__ == "__main__":
    unittest.main()

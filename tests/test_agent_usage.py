import json
import pathlib
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from http.server import ThreadingHTTPServer
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "agent"))
from agent_service import (
    Handler,
    compact_messages,
    context_window_for,
    estimate_messages_tokens,
    estimate_tokens,
)


class AgentUsageCompactionTests(unittest.TestCase):
    def test_context_windows_and_token_estimates(self):
        self.assertEqual(context_window_for("meta-llama/llama-3.1-8b-instruct"), 131072)
        self.assertEqual(context_window_for("ollama:llama3.2"), 8192)
        self.assertEqual(context_window_for("unknown/model"), 128000)
        self.assertEqual(estimate_tokens(""), 0)
        self.assertEqual(estimate_tokens("hello world!"), 3)
        self.assertGreater(estimate_messages_tokens([{"role": "user", "content": "x" * 400}]), 100)

    def test_compact_messages_summarizes_older_and_keeps_recent(self):
        messages = [{"role": "system", "content": "You are Bag-v2 Agent."}]
        for i in range(10):
            messages.append({"role": "user", "content": f"user message {i} " + "x" * 400})
            messages.append({"role": "assistant", "content": f"assistant reply {i} " + "y" * 400})

        def fake_model(provider, key, model, msgs, **kwargs):
            self.assertEqual(kwargs.get("tool_list"), [])
            return {"choices": [{"message": {"content": "Compact summary of earlier work."}}]}

        with patch("agent_service.call_model", side_effect=fake_model):
            new_messages, info = compact_messages(messages, 4000, "openrouter", "k", "m", None)
        self.assertIsNotNone(info)
        self.assertGreater(info["compactedCount"], 0)
        self.assertLess(len(new_messages), len(messages))
        self.assertIn("Compact summary of earlier work.", new_messages[0]["content"])
        self.assertEqual(new_messages[-1], messages[-1])
        self.assertLess(info["after"], info["before"])
        # No orphan tool message at the start of the kept tail.
        self.assertNotEqual(new_messages[1].get("role"), "tool")

    def test_compact_messages_never_orphans_tool_results(self):
        messages = [
            {"role": "system", "content": "sys"},
            {"role": "user", "content": "start " + "a" * 2000},
            {"role": "assistant", "content": "", "tool_calls": [{"id": "1", "type": "function",
                "function": {"name": "run_command", "arguments": "{\"command\":\"echo hi\"}"}}]},
            {"role": "tool", "tool_call_id": "1", "content": "exit=0\n" + "b" * 2000},
            {"role": "assistant", "content": "done " + "c" * 2000},
            {"role": "user", "content": "next " + "d" * 200},
        ]
        with patch("agent_service.call_model", side_effect=RuntimeError("offline")):
            new_messages, info = compact_messages(messages, 1200, "openrouter", "k", "m", None)
        self.assertIsNotNone(info)
        self.assertEqual(new_messages[-1], messages[-1])
        for message in new_messages[1:]:
            if message.get("role") == "tool":
                # A tool result is only allowed if its assistant call is kept too.
                self.assertTrue(any(m.get("tool_calls") for m in new_messages[1:new_messages.index(message)]))

    def test_agent_run_returns_usage_and_compacts_when_needed(self):
        calls = []

        def fake_model(provider, key, model, messages, **kwargs):
            calls.append(messages)
            if len(calls) == 1:
                return {
                    "choices": [{"message": {"role": "assistant", "content": "", "tool_calls": [
                        {"id": "c1", "type": "function",
                         "function": {"name": "write_file", "arguments": json.dumps({"path": "a.txt", "content": "x" * 400})}}
                    ]}}],
                    "usage": {"prompt_tokens": 1200, "completion_tokens": 50, "total_tokens": 1250},
                }
            return {
                "choices": [{"message": {"role": "assistant", "content": "All done"}}],
                "usage": {"prompt_tokens": 1300, "completion_tokens": 20, "total_tokens": 1320},
            }

        with tempfile.TemporaryDirectory() as folder, patch("agent_service.call_model", side_effect=fake_model), \
                patch("agent_service.context_window_for", return_value=2000):
            server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
            thread = threading.Thread(target=server.handle_request)
            thread.start()
            try:
                body = json.dumps({"provider": "openrouter", "apiKey": "test", "model": "test",
                    "prompt": "Build it", "workspace": folder}).encode()
                request = urllib.request.Request("http://127.0.0.1:%d/agent/run" % server.server_port,
                    data=body, headers={"Content-Type": "application/json"})
                with urllib.request.urlopen(request, timeout=15) as response:
                    result = json.load(response)
            finally:
                thread.join(timeout=2)
                server.server_close()
        self.assertEqual(result["reply"], "All done")
        self.assertEqual(result["usage"]["promptTokens"], 1300)
        self.assertEqual(result["usage"]["completionTokens"], 20)
        self.assertEqual(result["usage"]["calls"], 2)
        self.assertIn("usage", result)
        self.assertIsInstance(result["compactions"], list)


if __name__ == "__main__":
    unittest.main()


class OllamaAgentTests(unittest.TestCase):
    def test_agent_run_supports_ollama_without_api_key(self):
        seen = []

        def fake_model(provider, key, model, messages, **kwargs):
            seen.append((provider, key, model, kwargs.get("base_url")))
            return {"choices": [{"message": {"role": "assistant", "content": "Local done"}}]}

        with tempfile.TemporaryDirectory() as folder, patch("agent_service.call_model", side_effect=fake_model):
            server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
            thread = threading.Thread(target=server.handle_request)
            thread.start()
            try:
                body = json.dumps({"provider": "ollama", "model": "ollama:llama3.2:latest",
                    "prompt": "Say hi", "workspace": folder,
                    "baseUrl": "http://127.0.0.1:11434"}).encode()
                request = urllib.request.Request("http://127.0.0.1:%d/agent/run" % server.server_port,
                    data=body, headers={"Content-Type": "application/json"})
                with urllib.request.urlopen(request, timeout=15) as response:
                    result = json.load(response)
            finally:
                thread.join(timeout=2)
                server.server_close()
        self.assertEqual(result["reply"], "Local done")
        self.assertEqual(seen[0][0], "ollama")
        self.assertEqual(seen[0][1], "")
        self.assertEqual(seen[0][2], "llama3.2:latest")
        self.assertEqual(seen[0][3], "http://127.0.0.1:11434")


class LiveAgentProgressTests(unittest.TestCase):
    def test_progress_reports_active_stage_and_clears_after_run(self):
        started = threading.Event()
        release = threading.Event()
        seen_states = []

        def fake_model(provider, key, model, messages, **kwargs):
            if any(m.get("role") == "tool" for m in messages):
                return {"choices": [{"message": {"role": "assistant", "content": "Finished"}}]}
            started.set()
            release.wait(timeout=5)
            return {"choices": [{"message": {"role": "assistant", "content": "", "tool_calls": [
                {"id": "c1", "type": "function",
                 "function": {"name": "list_files", "arguments": "{}"}}
            ]}}]}

        with tempfile.TemporaryDirectory() as folder, patch("agent_service.call_model", side_effect=fake_model):
            server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
            server_thread = threading.Thread(target=server.serve_forever, daemon=True)
            server_thread.start()
            base = "http://127.0.0.1:%d" % server.server_port
            run_id = "progress-test-run"
            body = json.dumps({"provider": "openrouter", "apiKey": "test", "model": "test",
                "prompt": "Inspect workspace", "workspace": folder, "runId": run_id}).encode()
            request = urllib.request.Request(base + "/agent/run", data=body,
                headers={"Content-Type": "application/json"})
            worker = threading.Thread(target=lambda: urllib.request.urlopen(request, timeout=15).read())
            worker.start()
            try:
                self.assertTrue(started.wait(timeout=5))
                deadline = time.time() + 5
                while time.time() < deadline:
                    with urllib.request.urlopen(base + "/agent/progress?runId=" + run_id, timeout=5) as response:
                        state = json.load(response)
                    seen_states.append(state)
                    if state.get("stage") == "thinking" and state.get("step") == 1:
                        break
                    time.sleep(0.02)
                release.set()
                worker.join(timeout=10)
                with urllib.request.urlopen(base + "/agent/progress?runId=" + run_id, timeout=5) as response:
                    final = json.load(response)
            finally:
                release.set()
                server.shutdown()
                server.server_close()
        self.assertTrue(any(s.get("active") and s.get("stage") == "thinking" for s in seen_states))
        self.assertFalse(final.get("active"))
        self.assertEqual(final.get("log"), [])

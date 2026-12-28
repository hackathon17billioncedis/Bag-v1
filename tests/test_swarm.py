import json, pathlib, sys, tempfile, threading, unittest, urllib.request
from http.server import ThreadingHTTPServer
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "agent"))
from agent_service import Handler, run_helper

def tool(name, args):
    return {"choices": [{"message": {"role": "assistant", "tool_calls": [
        {"id": "call", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
    ]}}]}

def reply(text):
    return {"choices": [{"message": {"role": "assistant", "content": text}}]}

class SwarmTests(unittest.TestCase):
    def test_helpers_build_distinct_files_and_return_results(self):
        def model(provider, key, name, messages, **kwargs):
            system = messages[0]["content"]
            if system.startswith("You are a helper"):
                self.assertNotIn("delegate_tasks", [t["function"]["name"] for t in kwargs["tool_list"]])
                if messages[-1]["role"] == "tool":
                    return reply("File created")
                file = "one.txt" if "Create one" in messages[1]["content"] else "two.txt"
                return tool("write_file", {"path": file, "content": file})
            if messages[-1]["role"] == "tool":
                self.assertIn("File created", messages[-1]["content"])
                return reply("Integrated")
            return tool("delegate_tasks", {"tasks": [
                {"task": "Create one", "files": ["one.txt"]},
                {"task": "Create two", "files": ["two.txt"]}]})
        with tempfile.TemporaryDirectory() as folder, patch("agent_service.call_model", side_effect=model):
            server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
            thread = threading.Thread(target=server.handle_request)
            thread.start()
            try:
                data = json.dumps({"provider": "openrouter", "apiKey": "test", "model": "test",
                    "prompt": "Build", "workspace": folder, "runId": "test-run",
                    "swarm": {"enabled": True}}).encode()
                req = urllib.request.Request("http://127.0.0.1:%d/agent/run" % server.server_port,
                    data=data, headers={"Content-Type": "application/json"})
                with urllib.request.urlopen(req, timeout=15) as response:
                    result = json.load(response)
                self.assertEqual(result["reply"], "Integrated")
                self.assertEqual((pathlib.Path(folder) / "one.txt").read_text(), "one.txt")
                self.assertEqual((pathlib.Path(folder) / "two.txt").read_text(), "two.txt")
                self.assertIn("helper-1/finished", [entry["tool"] for entry in result["log"]])
                self.assertIn("helper-2/finished", [entry["tool"] for entry in result["log"]])
            finally:
                thread.join(timeout=2)
                server.server_close()

    def test_helper_cannot_write_unassigned_file(self):
        def model(provider, key, name, messages, **kwargs):
            if messages[-1]["role"] == "tool":
                self.assertIn("outside your assigned files", messages[-1]["content"])
                return reply("Blocked")
            return tool("write_file", {"path": "other.txt", "content": "no"})
        with tempfile.TemporaryDirectory() as folder, patch("agent_service.call_model", side_effect=model):
            result = run_helper(1, "Try", ["allowed.txt"], folder, "openrouter", "test", "test", None, [])
            self.assertEqual(result["reply"], "Blocked")
            self.assertFalse((pathlib.Path(folder) / "other.txt").exists())

if __name__ == "__main__":
    unittest.main()

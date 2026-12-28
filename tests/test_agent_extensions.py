import pathlib, sys, tempfile, unittest, json, threading, urllib.request
from unittest.mock import patch
from http.server import HTTPServer
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "agent"))
from agent_service import StdioMcp, Handler, workspace_resources, workspace_instructions

class AgentExtensionTests(unittest.TestCase):
    def test_stdio_tools(self):
        fixture = pathlib.Path(__file__).with_name("mcp_fixture.py").resolve()
        client = StdioMcp({"command": sys.executable, "args": ["-u", str(fixture)]}, str(fixture.parent))
        try:
            self.assertEqual(client.list_tools()[0]["name"], "echo")
            result = client.request("tools/call", {"name": "echo", "arguments": {"text": "hello"}})
            self.assertEqual(result["content"][0]["text"], "hello")
        finally:
            client.close()

    def test_agent_loop_calls_mcp_tool(self):
        fixture = pathlib.Path(__file__).with_name("mcp_fixture.py").resolve()
        seen = []
        def model(provider, key, name, messages, **kwargs):
            seen.append(messages.copy())
            if len(seen) == 1:
                self.assertTrue(any(t["function"]["name"] == "mcp_0_0" for t in kwargs["tool_list"]))
                return {"choices": [{"message": {"role": "assistant", "tool_calls": [
                    {"id": "call1", "type": "function", "function": {"name": "mcp_0_0", "arguments": '{"text":"hello"}'}}
                ]}}]}
            return {"choices": [{"message": {"role": "assistant", "content": "Finished"}}]}
        server = HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.handle_request)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as workspace, patch("agent_service.call_model", side_effect=model):
                body = json.dumps({"provider": "openrouter", "apiKey": "test", "model": "test",
                    "prompt": "Echo", "workspace": workspace, "mcpServers": {
                        "fixture": {"command": sys.executable, "args": ["-u", str(fixture)]}}}).encode()
                request = urllib.request.Request("http://127.0.0.1:%d/agent/run" % server.server_port,
                    data=body, headers={"Content-Type": "application/json"})
                with urllib.request.urlopen(request, timeout=15) as response:
                    result = json.load(response)
                self.assertEqual(result["log"][0]["tool"], "fixture/echo")
                self.assertIn("hello", seen[1][-1]["content"])
                self.assertEqual(result["reply"], "Finished")
        finally:
            thread.join(timeout=2)
            server.server_close()

    def test_instructions_are_opt_in(self):
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder)
            (root / "AGENTS.md").write_text("Use tests", encoding="utf-8")
            skill = root / ".agents/skills/example/SKILL.md"
            skill.parent.mkdir(parents=True)
            skill.write_text("Write concise notes", encoding="utf-8")
            resources = workspace_resources(folder)
            self.assertTrue(resources["agents"])
            self.assertEqual(resources["skills"], [".agents/skills/example/SKILL.md"])
            self.assertEqual(workspace_instructions(folder, {}), "")
            text = workspace_instructions(folder, {"useAgents": True, "skills": resources["skills"]})
            self.assertIn("Use tests", text)
            self.assertIn("Write concise notes", text)

if __name__ == "__main__":
    unittest.main()

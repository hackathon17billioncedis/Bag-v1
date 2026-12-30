import json
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "agent"))
from agent_service import (
    BUILD_ONLY_TOOLS,
    OLLAMA_TOOLS,
    PLAN_TOOLS,
    TOOLS,
    exec_tool,
    tool_summary,
)


class AgentToolsetTests(unittest.TestCase):
    def test_tool_schemas_are_consistent(self):
        names = [t["function"]["name"] for t in TOOLS]
        for expected in ("list_files", "find_files", "read_file", "search_files",
                         "write_file", "edit_file", "delete_file", "run_command", "ollama_models"):
            self.assertIn(expected, names)
        self.assertEqual(OLLAMA_TOOLS, TOOLS)
        self.assertNotIn("get_tags", names)
        plan_names = {t["function"]["name"] for t in PLAN_TOOLS}
        self.assertEqual(plan_names & BUILD_ONLY_TOOLS, set())
        self.assertIn("search_files", plan_names)
        self.assertIn("find_files", plan_names)

    def test_search_find_edit_and_delete_stay_in_workspace(self):
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder)
            (root / "src").mkdir()
            (root / "src" / "app.js").write_text("const title = 'Old';\nconsole.log(title);\n", encoding="utf-8")
            (root / "notes.txt").write_text("Old value and Old value\n", encoding="utf-8")
            (root / "bin.dat").write_bytes(b"\x00\x01Old\x00")

            found = exec_tool("find_files", {"pattern": "**/*.js"}, folder)
            self.assertIn("src/app.js", found)
            self.assertNotIn("bin.dat", found)

            hits = exec_tool("search_files", {"query": "Old", "glob": "*.js"}, folder)
            self.assertIn("src/app.js:1:", hits)
            self.assertNotIn("bin.dat", hits)
            self.assertEqual(exec_tool("search_files", {"query": "nothingmatches"}, folder), "no matches")

            ranged = exec_tool("read_file", {"path": "src/app.js", "startLine": 2, "endLine": 2}, folder)
            self.assertEqual(ranged, "console.log(title);")

            ambiguous = exec_tool("edit_file", {
                "path": "notes.txt", "oldText": "Old", "newText": "New"}, folder)
            self.assertIn("matched 2 times", ambiguous)

            edited = exec_tool("edit_file", {
                "path": "src/app.js", "oldText": "'Old'", "newText": "'New'"}, folder)
            self.assertIn("edited src/app.js", edited)
            self.assertIn("'New'", (root / "src" / "app.js").read_text(encoding="utf-8"))

            self.assertIn("blocked by workspace security policy",
                          exec_tool("edit_file", {"path": "../outside.txt", "oldText": "a", "newText": "b"}, folder))
            self.assertIn("blocked by workspace security policy",
                          exec_tool("delete_file", {"path": ".git/config"}, folder))
            self.assertIn("tool error:",
                          exec_tool("delete_file", {"path": "src"}, folder))

            self.assertIn("deleted src/app.js", exec_tool("delete_file", {"path": "src/app.js"}, folder))
            self.assertFalse((root / "src" / "app.js").exists())

    def test_plan_mode_blocks_mutating_tools(self):
        with tempfile.TemporaryDirectory() as folder:
            pathlib.Path(folder, "a.txt").write_text("hello", encoding="utf-8")
            for name in ("write_file", "edit_file", "delete_file", "run_command"):
                result = exec_tool(name, {"path": "a.txt", "oldText": "h", "newText": "H", "command": "echo hi"},
                                   folder, mode="plan")
                self.assertTrue(result.startswith("plan mode:"), name)
            self.assertIn("hello", exec_tool("read_file", {"path": "a.txt"}, folder, mode="plan"))

    def test_tool_summary_uses_relative_paths(self):
        with tempfile.TemporaryDirectory() as folder:
            summary = tool_summary("edit_file", {"path": pathlib.Path(folder) / "src" / "app.js"}, folder)
            self.assertEqual(summary, "src/app.js")
            self.assertIn("hello", tool_summary("search_files", {"query": "hello", "path": "src"}, folder))


if __name__ == "__main__":
    unittest.main()

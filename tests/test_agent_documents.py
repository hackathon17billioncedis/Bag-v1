import json
import pathlib
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from http.server import ThreadingHTTPServer

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "agent"))
from agent_service import Handler, PLAN_TOOLS, TOOLS, exec_tool


class AgentDocumentTests(unittest.TestCase):
    def test_document_tools_exposed(self):
        names = [t["function"]["name"] for t in TOOLS]
        self.assertIn("create_document", names)
        self.assertIn("analyze_file", names)
        self.assertIn("analyze_file", [t["function"]["name"] for t in PLAN_TOOLS])
        self.assertNotIn("create_document", [t["function"]["name"] for t in PLAN_TOOLS])

    def test_generate_and_analyze_all_formats(self):
        spec = {
            "title": "Quarterly Brief",
            "subtitle": "Leadership update",
            "sections": [{"heading": "Highlights", "level": 1, "body": "Strong growth.",
                          "bullets": ["Retention up", "Latency down"],
                          "table": {"headers": ["Metric", "Value"], "rows": [["Revenue", "1.2M"]]}}],
            "slides": [{"title": "Vision", "bullets": ["Fast", "Local"]}],
            "sheets": [{"name": "Budget", "columns": ["Item", "Cost"], "rows": [["Design", 5000]]}],
        }
        with tempfile.TemporaryDirectory() as folder:
            for ext in ("pdf", "docx", "pptx", "xlsx"):
                rel = f"reports/brief.{ext}"
                created = exec_tool("create_document", {"path": rel, **spec}, folder)
                self.assertIn("created reports/brief." + ext, created)
                target = pathlib.Path(folder) / rel
                self.assertGreater(target.stat().st_size, 1000)
                analysis = exec_tool("analyze_file", {"path": rel}, folder)
                self.assertIn("Analysis of reports/brief." + ext, analysis)
                self.assertIn("Quarterly Brief", analysis)

    def test_document_security_and_plan_mode(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertIn("plan mode:", exec_tool("create_document", {"path": "a.pdf", "title": "t"}, folder, mode="plan"))
            for bad in ("../escape.pdf", "C:/Windows/out.pdf", ".git/out.pdf", "file.exe"):
                result = exec_tool("create_document", {"path": bad, "title": "t"}, folder)
                self.assertIn("blocked by workspace security policy" if ".." in bad or bad.startswith("C:") or bad.startswith(".git") else "tool error:",
                              result, bad)
            self.assertIn("blocked by workspace security policy",
                          exec_tool("analyze_file", {"path": "../secret.pdf"}, folder))
            self.assertIn("tool error: file not found",
                          exec_tool("analyze_file", {"path": "missing.pdf"}, folder))

    def test_download_endpoint_is_workspace_confined(self):
        with tempfile.TemporaryDirectory() as folder:
            pathlib.Path(folder, "report.txt").write_text("hello report", encoding="utf-8")
            server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = "http://127.0.0.1:%d" % server.server_port
            try:
                with urllib.request.urlopen(base + "/download?workspace=" + urllib.parse.quote(folder) + "&path=report.txt", timeout=5) as r:
                    self.assertEqual(r.read(), b"hello report")
                    self.assertIn("attachment", r.headers.get("Content-Disposition", ""))
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(base + "/download?workspace=" + urllib.parse.quote(folder) + "&path=..", timeout=5)
                self.assertEqual(ctx.exception.code, 400)
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()

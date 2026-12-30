import unittest, sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).parent.parent / 'agent'))
import agent_service as svc

class ApprovalTests(unittest.TestCase):
    def setUp(self):
        svc.RUN_CTX.run_id = 'test-run'
        svc.RUN_CTX.require_approval = False
        svc.RUN_STATE['test-run'] = {'stage': 'thinking', 'tool': None, 'args': {}, 'step': 0, 'startedAt': 0}
        svc.RUN_PROGRESS['test-run'] = []
    def test_passthrough_when_disabled(self):
        self.assertTrue(svc.wait_for_approval('run_command', 'echo hi', command='echo hi'))
    def test_deny_blocks(self):
        svc.RUN_CTX.require_approval = True
        import threading
        def deny():
            import time; time.sleep(0.05)
            pend = svc._pending_approval('test-run')
            assert pend is not None
            svc.decide_approval(pend['approvalId'], False)
        t = threading.Thread(target=deny); t.start()
        self.assertFalse(svc.wait_for_approval('run_command', 'echo hi', command='echo hi'))
        t.join(timeout=5)
    def test_ssrf_guard(self):
        self.assertEqual(svc.assert_allowed_ollama_base_url('http://127.0.0.1:11434'), 'http://127.0.0.1:11434')
        with self.assertRaises(ValueError): svc.assert_allowed_ollama_base_url('http://169.254.169.254')
        with self.assertRaises(ValueError): svc.assert_allowed_ollama_base_url('http://user:pass@127.0.0.1:11434')
    def test_magic_ok(self):
        import tempfile, os
        with tempfile.TemporaryDirectory() as d:
            p = pathlib.Path(d) / 'x.pdf'; p.write_bytes(b'%PDF-1.7 hi')
            self.assertTrue(svc._magic_ok(p))
            p2 = pathlib.Path(d) / 'x.exe'; p2.write_bytes(b'MZ\x00\x00')
            self.assertFalse(svc._magic_ok(p2))

if __name__ == '__main__':
    unittest.main()

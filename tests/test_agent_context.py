import unittest
from agent.agent_service import build_messages


class AgentContextTests(unittest.TestCase):
    def test_includes_prior_turns_and_saved_context(self):
        messages = build_messages("Agent", "Continue", [
            {"role": "user", "content": "Plan the project"},
            {"role": "assistant", "content": "Plan ready"},
        ], {"saved": ["Prefers TypeScript"], "past": []})
        self.assertIn("Prefers TypeScript", messages[0]["content"])
        self.assertEqual([m["role"] for m in messages], ["system", "user", "assistant", "user"])
        self.assertEqual(messages[-1]["content"], "Continue")

    def test_bounds_history_and_ignores_invalid_roles(self):
        history = [{"role": "user", "content": str(i)} for i in range(20)]
        history.append({"role": "system", "content": "ignored"})
        messages = build_messages("Agent", "Next", history)
        self.assertEqual(len(messages), 17)
        self.assertNotIn("ignored", str(messages))


if __name__ == "__main__":
    unittest.main()

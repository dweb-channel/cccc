"""Boundary and transcript tests use only a disposable fixture and a scripted model."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from backend import CommandBackend, Reply
from run import run_trial
from workspace import RequestError, Workspace


class Script:
    def __init__(self, rounds):
        self.rounds = iter(rounds)
        self.inputs = []

    def generate(self, system, prompt):
        self.inputs.append((system, json.loads(prompt)))
        return Reply(json.dumps({"actions": next(self.rounds)}), ("fixture-model",), {})


class Boundaries(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="runner-fixture-")
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.root = self.base / "repo"
        self.out = self.base / "out"
        self.root.mkdir()
        self.out.mkdir()
        self.git("init", "-q")
        self.secret = self.base / "private"
        self.secret.write_text("DISALLOWED-PATH-CONTENTS")
        (self.root / "AGENTS.md").write_text("a common line\nreview the outcome\n")
        (self.root / "source.py").write_text("value = 'before'\n")
        (self.root / "domain.md").write_text("first line\nneedle here\nthird\n")
        (self.root / "alias.md").symlink_to(self.secret)
        (self.root / ".env").write_text("DISALLOWED-ENV-CONTENTS")
        self.git("add", "-f", ".")
        self.git(
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "fixture",
        )

    def git(self, *args):
        return subprocess.check_output(
            ["git", *args], cwd=self.root, stderr=subprocess.DEVNULL
        )

    def test_model_receives_only_the_reply_visible_through_protocol(self):
        scripts = Script(
            [
                [
                    {"op": "list", "glob": "*.md"},
                    {"op": "search", "text": "needle", "glob": "*.md"},
                    {"op": "read", "path": "domain.md", "start": 2, "end": 2},
                    {"op": "read", "path": "../private"},
                    {"op": "read", "path": ".env"},
                ],
                [
                    {
                        "op": "replace",
                        "path": "source.py",
                        "old": "'before'",
                        "new": "'after'",
                    },
                    {"op": "finish"},
                ],
            ]
        )
        ws = Workspace(self.root, ["source.py"])
        context = {
            "text": "review the outcome",
            "injected": [{"path": "AGENTS.md", "start_line": 2, "end_line": 2}],
            "listed": [],
        }
        final = run_trial(
            ws,
            context,
            "replace the value",
            self.out,
            scripts,
            "fixture-model",
            turns=3,
        )
        self.assertEqual(final["status"], "finished")
        self.assertEqual(final["changed_files"], ["source.py"])
        self.assertEqual(final["opened"], ["domain.md"])
        self.assertEqual(final["content_matched"], ["domain.md"])
        self.assertEqual(final["listed"], ["AGENTS.md", "domain.md"])
        self.assertEqual(
            final["prompt_context"]["injected"][0]["verification"], "exact"
        )
        self.assertEqual((self.root / "source.py").read_text(), "value = 'after'\n")
        transcript = (self.out / "trace.jsonl").read_text()
        self.assertNotIn("DISALLOWED-PATH-CONTENTS", transcript)
        self.assertNotIn("DISALLOWED-ENV-CONTENTS", transcript)
        records = [json.loads(x) for x in transcript.splitlines()]
        logged = [
            (v["system"], json.loads(v["prompt"]))
            for v in records
            if v["event"] == "model_request"
        ]
        self.assertEqual(logged, scripts.inputs)
        first, second = scripts.inputs
        self.assertEqual(first[1]["history"], [])
        self.assertEqual(
            second[1]["history"][0]["results"][2]["result"]["text"], "needle here\n"
        )
        self.assertNotIn(str(self.root), json.dumps(logged))
        self.assertNotIn(ws.head, json.dumps(logged))

    def test_file_boundary_works_for_ignored_files_links_and_hard_links(self):
        ws = Workspace(self.root, {"globs": ["*.py", "new/*"]})
        for bad in (
            ".git/HEAD",
            "alias.md",
            ".env",
            "/etc/hosts",
            "../private",
            "a/../domain.md",
            ".GiT/HEAD",
        ):
            with self.subTest(bad=bad), self.assertRaises(RequestError):
                ws.apply({"op": "read", "path": bad})
        with self.assertRaises(RequestError):
            ws.apply({"op": "write", "path": "AGENTS.md", "content": "bad"})
        (self.root / "new").symlink_to(self.base, target_is_directory=True)
        with self.assertRaises(RequestError):
            ws.apply({"op": "write", "path": "new/private", "content": "bad"})
        self.assertEqual(self.secret.read_text(), "DISALLOWED-PATH-CONTENTS")
        os.link(self.root / "source.py", self.base / "sibling-checkout-source")
        ws.apply({"op": "write", "path": "source.py", "content": "value = 2\n"})
        self.assertEqual(
            (self.base / "sibling-checkout-source").read_text(), "value = 'before'\n"
        )

    def test_no_change_and_undelivered_read_are_not_recorded_as_success_or_content(
        self,
    ):
        ws = Workspace(self.root, ["source.py"])
        scripts = Script([[{"op": "read", "path": "domain.md"}, {"op": "finish"}]])
        result = run_trial(
            ws, {"text": ""}, "Do work", self.out, scripts, "fixture-model"
        )
        self.assertEqual(result["status"], "no_change")
        self.assertEqual(result["read_requests"], ["domain.md"])
        self.assertEqual(result["opened"], [])

    def test_dirty_input_is_rejected(self):
        (self.root / "source.py").write_text("unsaved modification")
        with self.assertRaisesRegex(ValueError, "clean commit"):
            Workspace(self.root, ["source.py"])

    def test_adapter_extracts_only_final_content_and_runs_in_neutral_directory(self):
        adapter = self.base / "reply"
        adapter.write_text("""#!/usr/bin/env python3
import json,sys
from pathlib import Path
r=json.load(sys.stdin)
ok=not tuple(Path.cwd().iterdir()) and r["system"]=="instructions" and r["prompt"]=="task"
print(json.dumps({"text":"ack" if ok else "bad-cwd","model":"fixture-model","thinking":"private-internal",
                 "usage":{"input_tokens":3,"other_private":"private-internal"}}))
""")
        adapter.chmod(0o755)
        reply = CommandBackend("fixture-model", 10, adapter).generate(
            "instructions", "task"
        )
        self.assertEqual(reply, Reply("ack", ("fixture-model",), {"input_tokens": 3}))

    def test_cli_publishes_only_visible_adapter_output(self):
        adapter = self.base / "adapter"
        adapter.write_text("""#!/usr/bin/env python3
import json,sys
r=json.load(sys.stdin)
p=json.loads(r['prompt'])
a=([{'op':'read','path':'source.py'}] if not p['history'] else
   [{'op':'replace','path':'source.py','old':'before','new':'after'},{'op':'finish'}])
print(json.dumps({'model':r['model'],'text':json.dumps({'actions':a}),'thinking':'not-in-transcript'}))
""")
        adapter.chmod(0o755)
        context, task = self.base / "context", self.base / "task"
        context.write_text(
            '{"text":"review the outcome","injected":[{"path":"AGENTS.md","start_line":2,"end_line":2}]}'
        )
        task.write_text("Update the value.")
        import sys

        args = [
            sys.executable,
            str(Path(__file__).with_name("run.py")),
            "--checkout",
            str(self.root),
            "--out",
            str(self.out),
            "--context-file",
            str(context),
            "--task-file",
            str(task),
            "--allowed-writes",
            '["source.py"]',
            "--model",
            "fixture-model",
            "--adapter-executable",
            str(adapter),
        ]
        run = subprocess.run(args, capture_output=True, text=True, timeout=10)
        self.assertEqual(run.returncode, 0, run.stderr)
        result = json.loads((self.out / "summary.json").read_text())
        self.assertEqual(result["models_reported"], ["fixture-model"])
        self.assertEqual(result["opened"], ["source.py"])
        self.assertNotIn("not-in-transcript", (self.out / "trace.jsonl").read_text())
        self.assertEqual(
            result["prompt_context"]["injected"][0]["verification"], "exact"
        )

    def test_paged_search_reconstructs_hits_and_large_reads_are_explicitly_clipped(
        self,
    ):
        ws = Workspace(self.root, ["source.py"])
        ws.apply(
            {
                "op": "write",
                "path": "source.py",
                "content": "needle one\nneedle two\n" + "x" * 24_000,
            }
        )
        page = ws.apply(
            {"op": "search", "text": "needle", "glob": "source.py", "limit": 1}
        )
        self.assertTrue(page["more"])
        after = ws.apply(
            {
                "op": "search",
                "text": "needle",
                "glob": "source.py",
                "limit": 1,
                "offset": page["next_offset"],
            }
        )
        self.assertFalse(after["more"])
        self.assertEqual(
            [page["matches"][0]["line"], after["matches"][0]["line"]], [1, 2]
        )
        read = ws.apply({"op": "read", "path": "source.py", "start": 3, "end": 3})
        self.assertTrue(read["clipped"])
        self.assertEqual(len(read["text"]), 18_000)


if __name__ == "__main__":
    unittest.main()

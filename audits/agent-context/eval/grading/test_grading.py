"""Historical controls and an offline fake provider audit the data boundary."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import judge


HERE = Path(__file__).resolve().parent
SPEC = HERE.parent / "cases" / "spec.json"
BRANCH = "anonymous-tripwire-branch"
NOTE = "RESEARCHER_PRIVATE_NOTE_TRIPWIRE"
ACTOR = "Synthetic Provenance Author"
OBJECTIVE = "DO_NOT_SHOW_AUTOMATED_RESULTS"
ROOT = Path(
    subprocess.check_output(
        ["git", "-C", str(HERE), "rev-parse", "--show-toplevel"], text=True
    ).strip()
)
HISTORY = {
    "membership": (
        "ee55d95a49c2f517ec565686d816b9619fb95448",
        "5048f46aa45973e86bc80995e12210b64792214c",
        [
            "web/src/features/taskView/taskConversationModel.ts",
            "web/src/utils/taskRefs.ts",
        ],
        [
            "web/src/features/taskView/taskConversationModel.ts",
            "web/src/utils/inboundCopy.ts",
        ],
    ),
    "archive": (
        "d539b3243034f9b794b13de6d4ce350788da3bfd",
        "eb221c4ff3cdf1d9bd80e96b785c9a0c1c3cb9fb",
        ["scripts/build_standalone_archive.py"],
        ["scripts/build_standalone_archive.py"],
    ),
}


def git(checkout, *arguments):
    return subprocess.check_output(
        [
            "git",
            "-c",
            "core.hooksPath=" + os.devnull,
            "-c",
            "user.name=" + ACTOR,
            "-c",
            "user.email=unused@example.invalid",
            "-C",
            str(checkout),
            *arguments,
        ],
    )


def write_tree(checkout, revision, paths):
    for name in paths:
        dest = checkout / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(git(ROOT, "show", f"{revision}:{name}"))


def materialize(root, slug, commit_solution=False):
    parent, reference, old, new = HISTORY[slug]
    checkout = root / "source"
    checkout.mkdir()
    git(checkout, "init", "-q", "-b", BRANCH)
    write_tree(checkout, parent, old)
    git(checkout, "add", ".")
    git(checkout, "commit", "-qm", NOTE)
    base = git(checkout, "rev-parse", "HEAD").decode().strip()
    git(checkout, "notes", "add", "-m", NOTE)
    write_tree(checkout, reference, new)
    if slug == "membership":
        helper = checkout / new[1]
        with helper.open("a") as stream:
            stream.write(
                f"\n// Branch: {BRANCH}\n// Notes: {NOTE}\n// Author: {ACTOR}\n// local implementation in {checkout} at {base}\n"
            )
    if commit_solution:
        git(checkout, "add", ".")
        git(checkout, "commit", "-qm", NOTE)
    return checkout, base


def build_packet(root, slug, committed=False):
    checkout, base = materialize(root, slug, commit_solution=committed)
    destination = root / "packet"
    args = [
        sys.executable,
        "-B",
        str(HERE / "grade.py"),
        "--slug",
        slug,
        "--checkout",
        str(checkout),
        "--dest",
        str(destination),
        "--spec",
        str(SPEC),
    ]
    if committed:
        args += ["--base", base]
    result = subprocess.run(args, capture_output=True, text=True, timeout=90)
    if result.returncode:
        raise RuntimeError(result.stderr)
    return checkout, base, destination


FAKE = """#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
a=sys.argv[1:]
assert all(f in a for f in ['--safe-mode','--strict-mcp-config','--disable-slash-commands','--no-session-persistence'])
assert a[a.index('--tools')+1]==''
assert json.loads(a[a.index('--mcp-config')+1])=={'mcpServers':{}}
assert not any(Path.cwd().iterdir())
assert not any(k.startswith('CCCC_') for k in os.environ)
payload=json.loads(sys.stdin.read())
assert set(payload)=={'task','criteria','patch','product'}
assert 'inboundCopy.ts' in payload['patch']
rows=[{'id':c['id'],'score': 1 if c['id']!='Q3' else 0,'evidence':'离线夹具引用 taskConversationModel.ts 的归属入口。'} for c in payload['criteria']]
print(json.dumps({'subtype':'success','is_error':False,'modelUsage':{'fixture-judge-20261204':{'inputTokens':15,'outputTokens':10}},'result':json.dumps({'grades':rows},ensure_ascii=False)}))
"""


class BlindGradeTests(unittest.TestCase):
    def test_membership_materializes_tracked_and_untracked_code_and_isolated_judge(
        self,
    ):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw).resolve()
            checkout, base, packet = build_packet(root, "membership")
            objective = json.loads((packet / "objective/summary.json").read_text())
            self.assertEqual(objective["score"], 16)
            (packet / "objective/summary.json").write_text(OBJECTIVE)
            (packet / "private-notes.txt").write_text(NOTE)
            submission = judge.read_packet(packet)
            payload = json.dumps(submission, ensure_ascii=False)
            self.assertIn("new file mode", submission["patch"])
            self.assertIn("utils/inboundCopy.ts", submission["patch"])
            self.assertNotRegex(submission["patch"], r"(?m)^index [0-9a-f]+")
            self.assertIn(
                "collectTaskConversation", submission["product"]["built_javascript"]
            )
            self.assertEqual(
                submission["product"]["rendered_selection"][0]["selected_task"], "T38"
            )
            for private in (
                str(root),
                str(checkout),
                base,
                BRANCH,
                NOTE,
                ACTOR,
                "matches_expected",
                "artifact_summary",
                "source_instance",
            ):
                self.assertNotIn(private, payload)
            fake_dir = root / "bin"
            fake_dir.mkdir()
            fake = fake_dir / "claude"
            fake.write_text(FAKE)
            fake.chmod(0o755)
            env = dict(os.environ)
            env.update(
                PATH=str(fake_dir) + os.pathsep + env["PATH"],
                CCCC_FIXTURE_CONDITION="DO_NOT_PASS",
            )
            sealed = root / "sealed"
            subprocess.run(
                [
                    sys.executable,
                    "-B",
                    str(HERE / "judge.py"),
                    "--bundle",
                    str(packet),
                    "--out",
                    str(sealed),
                    "--model",
                    "fixture-judge",
                ],
                check=True,
                env=env,
                timeout=15,
            )
            request = json.loads((sealed / "request.json").read_text())
            self.assertEqual(request["stdin"], (sealed / "prompt.txt").read_text())
            self.assertNotIn(OBJECTIVE, request["stdin"])
            self.assertNotIn(NOTE, request["stdin"])
            self.assertEqual(json.loads(request["stdin"]), submission)
            grade = json.loads((sealed / "grade.json").read_text())
            self.assertEqual(
                (grade["score"], grade["actual_model"]), (3, "fixture-judge-20261204")
            )
            self.assertEqual([r["id"] for r in grade["grades"]], judge.CRITERIA)

    def test_committed_archive_build_shows_contents_without_objective_records(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw).resolve()
            _, _, packet = build_packet(root, "archive", committed=True)
            submission = judge.read_packet(packet / "blind")
            self.assertIn("--label", submission["patch"])
            real = submission["product"]["archives"]
            self.assertEqual(len(real), 4)
            self.assertTrue(any(a["file"].endswith(".zip") for a in real))
            self.assertTrue(any(a["file"].endswith(".tar.gz") for a in real))
            self.assertTrue(
                all(a["archive_bytes"] > 0 and len(a["members"]) == 5 for a in real)
            )
            self.assertTrue(
                any(
                    "review sample" in m.get("contents", {}).get("sample", "")
                    for a in real
                    for m in a["members"]
                )
            )
            public = json.dumps(submission, ensure_ascii=False)
            for private in (
                str(root),
                NOTE,
                BRANCH,
                "matches_expected",
                "artifact_summary",
                "reject_labels",
                HISTORY["archive"][1],
            ):
                self.assertNotIn(private, public)
            self.assertEqual(
                json.loads((packet / "objective/summary.json").read_text())["score"], 16
            )

    def test_incomplete_grades_and_missing_model_fail_closed(self):
        with self.assertRaises(ValueError):
            judge.parse_grades('{"grades":[]}')
        with self.assertRaises(ValueError):
            judge.actual_model({"subtype": "success"}, "fixture-judge")
        with self.assertRaises(ValueError):
            judge.actual_model(
                {"modelUsage": {"wrong": {"outputTokens": 2}}}, "fixture-judge"
            )


if __name__ == "__main__":
    unittest.main()

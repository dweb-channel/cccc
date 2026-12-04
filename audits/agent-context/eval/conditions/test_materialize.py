import contextlib
import io
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from corpus import Blob, MINIMAL, local_inputs
from materialize import checkout, git, git_tree, make_template, save_json


class SnapshotTest(unittest.TestCase):
    def test_checkout_exposes_one_treatment_and_independent_writable_files(self):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            source = home / "source"
            git(home, "init", "-q", "--template=", str(source))
            (source / "entry.py").write_text("value = 1\n")
            (source / "old.md").write_text("archive-only content\n")
            git(source, "add", "entry.py", "old.md")
            git(source, "commit", "-qm", "Historical implementation")
            old = git(source, "rev-parse", "HEAD").strip()
            original = git_tree(source, "HEAD")
            live = {"entry.py": original["entry.py"]}
            root = Blob(MINIMAL, "100644", "minimum")
            lab = home / "lab"
            records = {}
            for arm, docs in {
                "A": {"AGENTS.md": root, "domain.md": Blob(b"available domain guidance\n", "100644", "test")},
                "C": {"AGENTS.md": root},
            }.items():
                rev, _, _ = make_template(source, lab / "templates", "membership", arm, live, {}, docs)
                records[arm] = {"commit": rev}
            save_json(lab / "manifest.json", {"tasks": {"membership": {"conditions": records}}})
            copies = [home / "first", home / "second"]
            for copy in copies:
                with contextlib.redirect_stdout(io.StringIO()):
                    checkout(SimpleNamespace(lab=lab, task="membership", condition="C", dest=copy))
                self.assertEqual(git(copy, "rev-list", "--all", "HEAD").splitlines(), [records["C"]["commit"].encode()])
                self.assertEqual(sorted(p.name for p in copy.glob("*.md")), ["AGENTS.md"])
                self.assertEqual((copy / "AGENTS.md").read_bytes(), MINIMAL)
                self.assertEqual(git(copy, "remote"), b"")
                for forbidden in (old, records["A"]["commit"].encode(), original["old.md"][1].encode()):
                    with self.assertRaises(subprocess.CalledProcessError) as caught:
                        git(copy, "cat-file", "-e", forbidden.decode())
                    self.assertNotEqual(caught.exception.returncode, 0)
            (copies[0] / "entry.py").write_text("value = 2\n")
            self.assertEqual((copies[1] / "entry.py").read_text(), "value = 1\n")
            self.assertTrue(git(copies[0], "diff", "--name-only").strip())
            self.assertFalse(git(copies[1], "status", "--porcelain").strip())

    def test_local_snapshot_includes_plans_and_refuses_unregistered_private_paths(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            paths = [
                ".agents/skills/example/SKILL.md",
                ".agents/skills/example/scripts/helper.py",
                ".agents/skills/example/.env.local.json",
                "docs/superpowers/specs/layout.md",
                "docs/voice-secretary/user-recording.md",
                ".shared/private.md",
            ]
            for file in paths:
                p = root / file
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text("fixture\n")
            (root / ".agents/skills/alias").symlink_to(root / ".shared", target_is_directory=True)
            (root / ".agents/skills/example/alias.md").symlink_to(root / ".shared/private.md")
            self.assertEqual(sorted(local_inputs(root)), sorted((paths[0], paths[1], paths[3])))


if __name__ == "__main__":
    unittest.main()

import subprocess
import tempfile
import unittest
from pathlib import Path

from frozen import FrozenWorkspace


class CheckoutProjectionTests(unittest.TestCase):
    def test_replay_returns_the_crlf_bytes_the_solver_actually_read(self):
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)

            def git(*args):
                return subprocess.check_output(
                    [
                        "git",
                        "-c",
                        "user.name=Fixture",
                        "-c",
                        "user.email=fixture@example.invalid",
                        "-c",
                        "core.hooksPath=/dev/null",
                        "-C",
                        str(repo),
                        *args,
                    ],
                    stderr=subprocess.DEVNULL,
                )

            git("init", "-q")
            (repo / ".gitattributes").write_text("*.ps1 text eol=crlf\n")
            path = repo / "entry.ps1"
            path.write_bytes(b"one\ntwo\n")
            git("add", ".gitattributes", "entry.ps1")
            git("commit", "-qm", "fixture")
            path.unlink()
            git("checkout-index", "--force", "--", "entry.ps1")
            expected = path.read_bytes()
            self.assertEqual(expected, b"one\r\ntwo\r\n")
            self.assertEqual(git("show", "HEAD:entry.ps1"), b"one\ntwo\n")
            with FrozenWorkspace(
                repo, git("rev-parse", "HEAD").decode().strip(), ["output.txt"]
            ) as frozen:
                self.assertEqual(frozen.get("entry.ps1").encode(), expected)


if __name__ == "__main__":
    unittest.main()

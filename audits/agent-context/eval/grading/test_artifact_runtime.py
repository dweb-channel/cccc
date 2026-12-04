import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from prepare_web_runtime import prepare


class DependencyRuntimeTests(unittest.TestCase):
    def test_a_declared_locked_import_loads_from_the_artifact_outside_the_checkout(
        self,
    ):
        with tempfile.TemporaryDirectory() as temp:
            study = Path(temp)
            checkout = study / "trials/r1/checkout"
            project = checkout / "web"
            artifact = study / "grades/r1/entry.mjs"
            vendor = study / "package"
            for directory in (project, artifact.parent, vendor):
                directory.mkdir(parents=True)
            (vendor / "package.json").write_text(
                json.dumps(
                    {"name": "trial-example", "version": "1.0.0", "main": "index.js"}
                )
            )
            (vendor / "index.js").write_text("module.exports = 17\n")
            (study / "anonymous-roster.json").write_text(
                '[{"id":"r1","task":"membership"}]'
            )
            artifact.write_text(
                "import value from 'trial-example'; console.log(value)\n"
            )

            with patch.dict(os.environ, {"NPM_CONFIG_CACHE": str(study / "cache")}):
                subprocess.run(
                    ["npm", "pack", "--silent", "--ignore-scripts"],
                    cwd=vendor,
                    check=True,
                    capture_output=True,
                )
                package = vendor / "trial-example-1.0.0.tgz"
                (project / "package.json").write_text(
                    json.dumps(
                        {
                            "name": "fixture",
                            "version": "1.0.0",
                            "dependencies": {"trial-example": "file:" + str(package)},
                        }
                    )
                )
                subprocess.run(
                    [
                        "npm",
                        "install",
                        "--package-lock-only",
                        "--offline",
                        "--no-audit",
                        "--ignore-scripts",
                    ],
                    cwd=project,
                    check=True,
                    capture_output=True,
                )
                subprocess.run(["git", "init", "-q"], cwd=checkout, check=True)
                subprocess.run(["git", "add", "web"], cwd=checkout, check=True)
                subprocess.run(
                    [
                        "git",
                        "-c",
                        "user.name=Fixture",
                        "-c",
                        "user.email=test@example.invalid",
                        "-c",
                        "core.hooksPath=/dev/null",
                        "commit",
                        "-qm",
                        "locked fixture",
                    ],
                    cwd=checkout,
                    check=True,
                )
                before = subprocess.run(
                    ["node", str(artifact)], capture_output=True, text=True
                )
                self.assertIn("ERR_MODULE_NOT_FOUND", before.stderr)
                prepare(study, "r1")
                self.assertEqual(
                    subprocess.check_output(["node", str(artifact)], text=True).strip(),
                    "17",
                )
                self.assertFalse((project / "node_modules").exists())
                self.assertEqual(
                    subprocess.check_output(
                        ["git", "status", "--porcelain"], cwd=checkout
                    ),
                    b"",
                )


if __name__ == "__main__":
    unittest.main()

"""Negative controls for evidence packaging and per-member verification."""

from __future__ import annotations

import gzip
import hashlib
import io
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from archive_evidence import Scanner, safe_name, verify_package


def tar_bytes(files):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as zipped:
        for name, data in files:
            t = tarfile.TarInfo(name)
            t.size = len(data)
            zipped.addfile(t, io.BytesIO(data))
    return buf.getvalue()


class ArchiveEvidenceTests(unittest.TestCase):
    def test_hashes_cover_every_member_and_reject_modified_content(self):
        with tempfile.TemporaryDirectory() as d:
            package = Path(d) / "qa.tar"
            text = b"original\n"
            record = hashlib.sha256(text).hexdigest().encode() + b"  observation.txt\n"
            package.write_bytes(
                tar_bytes([("observation.txt", text), ("MANIFEST.sha256", record)])
            )
            self.assertEqual(verify_package(package)["verified_files"], 1)
            package.write_bytes(
                tar_bytes(
                    [("observation.txt", b"changed"), ("MANIFEST.sha256", record)]
                )
            )
            with self.assertRaisesRegex(ValueError, "differs"):
                verify_package(package)
            package.write_bytes(
                tar_bytes(
                    [
                        ("observation.txt", text),
                        ("unregistered", b"x"),
                        ("MANIFEST.sha256", record),
                    ]
                )
            )
            with self.assertRaisesRegex(ValueError, "differs"):
                verify_package(package)

    def test_nested_transcripts_cannot_smuggle_a_configured_secret(self):
        value = "fixture-" + "q" * 38
        with patch.dict(os.environ, {"SYNTHETIC_AUDIT_API_KEY": value}):
            scan = Scanner()
            nested = tar_bytes(
                [("receipt.txt.gz", gzip.compress(("demo " + value).encode()))]
            )
            with self.assertRaisesRegex(
                ValueError, "Configured credential"
            ) as captured:
                scan.examine("evidence.tar", nested)
            self.assertNotIn(value, str(captured.exception))

    def test_nested_private_notes_dependencies_and_indirection_are_rejected(self):
        scan = Scanner({"space/recording.md"})
        for path in (
            "project/node_modules/data.js",
            "root/checkout/version",
            "archive/.env",
            "archive/../note",
            "project/space/recording.md",
        ):
            with self.assertRaises(ValueError):
                safe_name(path, scan.private_paths)
        b = io.BytesIO()
        with tarfile.open(fileobj=b, mode="w") as t:
            member = tarfile.TarInfo("some/link")
            member.type = tarfile.SYMTYPE
            member.linkname = "../../../item"
            t.addfile(member)
        with self.assertRaisesRegex(ValueError, "Non-regular"):
            scan.examine("review.tar", b.getvalue())


if __name__ == "__main__":
    unittest.main()

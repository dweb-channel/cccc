import hashlib
from pathlib import Path
import tempfile
import unittest

from merge import disposition


class DispositionTest(unittest.TestCase):
    def test_tracks_the_original_line_when_new_lines_move_unchanged_claims(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            inventory, checkout = base / "inventory", base / "checkout"
            inventory.mkdir()
            checkout.mkdir()
            old = b"first\r\nold rule\r\nlast\r\n"
            (inventory / "original.md").write_bytes(old)
            (checkout / "AGENTS.md").write_bytes(b"preamble\nfirst\nnew rule\nlast\n")
            row = {
                "origin": "git_baseline",
                "path": "AGENTS.md",
                "sha256": hashlib.sha256(old).hexdigest(),
                "claim_domain": True,
                "snapshot": "original.md",
            }
            state, byte_count, changed = disposition(row, inventory, checkout, base)
            self.assertEqual((state, changed), ("modified", {2}))
            self.assertEqual(byte_count, (checkout / "AGENTS.md").stat().st_size)
            (inventory / "original.md").write_bytes(b"changed source")
            with self.assertRaisesRegex(ValueError, "Snapshot differs"):
                disposition(row, inventory, checkout, base)

    def test_metadata_only_inputs_require_no_body_or_path(self):
        self.assertEqual(
            disposition({"origin": "private_metadata_only", "metadata_only": True}, None, None, None),
            ("metadata_only", None, set()),
        )


if __name__ == "__main__":
    unittest.main()

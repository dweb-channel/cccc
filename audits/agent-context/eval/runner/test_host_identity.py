import os
import unittest
from unittest.mock import patch

from backend import safe_environment


class HostIdentityTests(unittest.TestCase):
    def test_inference_subprocess_gets_user_for_keychain_and_no_group_identity(self):
        with patch.dict(os.environ, {"USER": "agent-eval", "CCCC_GROUP_ID": "private"}, clear=True):
            self.assertEqual(safe_environment(), {"USER": "agent-eval"})


if __name__ == "__main__":
    unittest.main()

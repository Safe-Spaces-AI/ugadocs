import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from setup_hub import configure, deploy


class HubSetup(unittest.TestCase):
    def test_existing_credentials_survive_reruns(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = configure(root, "first@example.org")
            initial = path.read_bytes()
            self.assertEqual(configure(root, "first@example.org").read_bytes(), initial)
            with self.assertRaises(ValueError):
                configure(root, "other@example.org")
            self.assertEqual(path.read_bytes(), initial)

    def test_invalid_email_cannot_inject_settings(self):
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(ValueError):
            configure(Path(directory), "a@example.org\nUGADOCS_PORT=1")

    @patch("setup_hub.subprocess.run")
    def test_config_error_stops_before_launch(self, run):
        run.side_effect = subprocess.CalledProcessError(1, ["docker"])
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(subprocess.CalledProcessError):
            deploy(Path(directory), "first@example.org", False)
        self.assertEqual(run.call_count, 1)

    @patch("setup_hub.subprocess.run")
    def test_wait_for_health(self, run):
        with tempfile.TemporaryDirectory() as directory:
            deploy(Path(directory), "first@example.org", False)
        self.assertIn("--wait", run.call_args.args[0])


if __name__ == "__main__":
    unittest.main()

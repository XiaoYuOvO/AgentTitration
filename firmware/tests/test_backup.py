import hashlib
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from backup import backup_board, verify_backup


class BackupTests(unittest.TestCase):
    def test_backup_round_trip_and_interruption(self):
        content = b"\xff\x00Pico"
        tree = {"/app": None, "/app/file.py": hashlib.sha256(content).hexdigest(), "/empty": None}
        board = {"machine": "Pico", "platform": "rp2", "instance_id": "board",
                 "implementation": "micropython", "version": [1, 24, 1]}
        with tempfile.TemporaryDirectory() as target, patch("backup.copy_file", side_effect=lambda b, p, out: out.write(content)):
            with patch("backup.fingerprint", side_effect=[tree, tree]):
                result = backup_board(None, board, target)
            archive = Path(result["backup"])
            manifest = verify_backup(archive)
            self.assertEqual(manifest["files"]["/app/file.py"]["byte_length"], len(content))
            self.assertIsNone(manifest["files"]["/empty"])
            with ZipFile(archive) as saved:
                self.assertEqual(saved.read("files/app/file.py"), content)
            with patch("backup.fingerprint", side_effect=[tree, {}]), self.assertRaises(ValueError):
                backup_board(None, board, target)
            self.assertEqual(list(Path(target).iterdir()), [archive])
            with ZipFile(archive, "a") as saved:
                saved.writestr("unexpected", b"")
            with self.assertRaises(ValueError):
                verify_backup(archive)

    def test_changed_readback_is_rejected_before_publication(self):
        tree = {"/main.py": "0" * 64}
        board = {"machine": "Pico", "platform": "rp2", "instance_id": "board",
                 "implementation": "micropython", "version": [1, 24, 1]}
        with tempfile.TemporaryDirectory() as target, patch("backup.fingerprint", return_value=tree), \
                patch("backup.copy_file", side_effect=lambda b, p, out: out.write(b"changed")):
            with self.assertRaises(ValueError):
                backup_board(None, board, target)
            self.assertEqual(list(Path(target).iterdir()), [])

import io
import json
from pathlib import Path
import sys
import unittest
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from package_firmware import FILES, ROOT, TARGET, reference, verify


class PackageTests(unittest.TestCase):
    def archive(self, extra=None, corrupt=None):
        data = io.BytesIO()
        members = {path: (ROOT / "firmware" / path).read_bytes() for path in FILES}
        manifest = {**TARGET, "git_commit": "a" * 40, "files": {p: reference(v) for p, v in members.items()}}
        with ZipFile(data, "w") as archive:
            if extra:
                archive.writestr(extra, b"")
            for name, content in members.items():
                archive.writestr(name, b"changed" if name == corrupt else content)
            archive.writestr("manifest.json", json.dumps(manifest))
        return data

    def test_candidate_validates_and_rejects_extra_or_damaged_members(self):
        self.assertEqual(verify(self.archive())["firmware_version"], "at-diag.1")
        with self.assertRaises(ValueError):
            verify(self.archive(extra="../main.py"))
        with self.assertRaises(ValueError):
            verify(self.archive(corrupt="app/session.py"))

from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from install_image import InstallTransaction, hashes, verify_files


class MemoryBoard:
    def __init__(self, tree):
        self.files = dict(tree)
        self.count = 0
        self.interrupt = 0

    def changed(self):
        self.count += 1
        if self.count == self.interrupt:
            raise IOError("simulated disconnect")

    def tree(self):
        return hashes(self.files)

    def read(self, path):
        return self.files[path]

    def mkdir(self, path):
        assert path not in self.files
        self.files[path] = None
        self.changed()

    def remove(self, path, directory=False):
        assert directory == (self.files[path] is None)
        assert not any(p.startswith(path + "/") for p in self.files)
        del self.files[path]
        self.changed()

    def rename(self, old, new):
        assert new not in self.files
        self.files[new] = self.files.pop(old)
        self.changed()

    def write(self, path, data):
        self.files[path] = data[:1]
        self.changed()
        self.files[path] = data
        self.changed()


class InstallTests(unittest.TestCase):
    def setUp(self):
        original = {"/main.py": b"original", "/legacy.py": b"keep", "/config.json": b"site"}
        self.images = SimpleNamespace(original=original, installed={**original, "/config": None, "/config/hardware.json": b"off",
                                      "/app": None, "/app/runtime.py": b"new", "/main.py": b"diagnostic"}, stage="/.at-maint-test")

    def test_interruption_after_each_file_operation_is_resumable(self):
        for rollback in (False, True):
            start = self.images.installed if rollback else self.images.original
            end = self.images.original if rollback else self.images.installed
            normal = MemoryBoard(start)
            InstallTransaction(normal, self.images, rollback).apply()
            self.assertEqual(normal.files, end)
            for step in range(1, normal.count + 1):
                with self.subTest(rollback=rollback, step=step):
                    board = MemoryBoard(start)
                    board.interrupt = step
                    transaction = InstallTransaction(board, self.images, rollback)
                    with self.assertRaises(IOError):
                        transaction.apply()
                    if "/main.py" in board.files:
                        self.assertIn(transaction.outside(board.tree()), (hashes(start), hashes(end)))
                    transaction.apply()
                    self.assertEqual(board.files, end)

    def test_verify_installed_package_and_retained_profile(self):
        files = {"main.py": b"diagnostic", "manifest.json": b"manifest",
                 "config/hardware.json": b'{"hardware_verified":false}'}
        board = MemoryBoard({"/" + p: value for p, value in files.items()})
        board.files["/config/hardware.json"] = b'{"hardware_verified": false}\n'
        verify_files(board, files)
        for path in files:
            with self.subTest(path=path):
                previous = board.files["/" + path]
                board.files["/" + path] = b'{"hardware_verified":0}'
                with self.assertRaises(ValueError):
                    verify_files(board, files)
                board.files["/" + path] = previous
        self.assertEqual(board.count, 0)

    def test_changed_site_and_bad_transfer_preserve_evidence(self):
        board = MemoryBoard(self.images.original)
        board.files["/config.json"] = b"changed"
        transaction = InstallTransaction(board, self.images)
        with self.assertRaises(ValueError):
            transaction.apply()
        self.assertEqual(board.count, 0)
        board.files["/config.json"] = b"site"
        board.write = lambda path, data: board.files.update({path: b"bad"})
        with self.assertRaisesRegex(ValueError, "回读"):
            transaction.apply()
        self.assertNotIn("/main.py", board.files)
        self.assertEqual(board.files[transaction.entry], b"original")
        del board.write
        InstallTransaction(board, self.images, rollback=True).apply()
        self.assertEqual(board.files, self.images.original)

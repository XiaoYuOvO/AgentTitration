import hashlib
import io
import json
from pathlib import Path
from zipfile import ZipFile

from backup import member, verify_backup
from device_files import copy_file, fingerprint
from package_firmware import contents

MISSING = object()
ENTRY = "/main.py"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def hashes(tree):
    return {k: None if v is None else digest(v) for k, v in tree.items()}


def package_files(source):
    with ZipFile(source) as archive:
        manifest, files = contents(archive)
        files["manifest.json"] = archive.read("manifest.json")
    return manifest, files


def same_profile(left, right):
    return json.dumps(json.loads(left), sort_keys=True) == json.dumps(json.loads(right), sort_keys=True)


def verify_files(fs, files):
    tree = fs.tree()
    if "/boot.py" in tree or any(p.startswith("/.at-maint-") for p in tree):
        raise ValueError("存在额外启动入口或待完成的维护操作。")
    for name, data in files.items():
        path = "/" + name
        if tree.get(path) == digest(data):
            continue
        if name == "config/hardware.json" and tree.get(path) and same_profile(fs.read(path), data):
            continue
        raise ValueError("板端文件与诊断包不符: " + path)


class Images:
    def __init__(self, package_path, backup_path, identity):
        package = Path(package_path).read_bytes()
        backup = Path(backup_path).read_bytes()
        self.stage = "/.at-maint-" + digest(digest(package).encode() + digest(backup).encode())[:24]
        saved = verify_backup(io.BytesIO(backup))
        for key in ("instance_id", "machine", "platform", "implementation", "version"):
            if saved["board"][key] != identity[key]:
                raise ValueError("备份与当前设备身份不符。")
        if not identity["target_runtime"]:
            raise ValueError("目标运行时不符。")
        with ZipFile(io.BytesIO(backup)) as archive:
            self.original = {p: None if v is None else archive.read(member(p)) for p, v in saved["files"].items()}
        self.manifest, files = package_files(io.BytesIO(package))
        if any(path.startswith("/.at-maint-") for path in self.original) or "/boot.py" in self.original:
            raise ValueError("需先核对现场启动入口与维护目录。")
        self.installed = dict(self.original)
        for name, data in files.items():
            path = "/" + name
            parent = path.rsplit("/", 1)[0]
            if parent:
                if self.original.get(parent) is not None:
                    raise ValueError("包的父目录与原文件冲突。")
                self.installed[parent] = None
            if self.original.get(path, MISSING) is None:
                raise ValueError("包成员与原目录冲突。")
            if name == "config/hardware.json" and path in self.original:
                if not same_profile(self.original[path], data):
                    raise ValueError("现场配置需先转换。")
                data = self.original[path]
            self.installed[path] = data


class BoardFiles:
    def __init__(self, board):
        self.board = board

    def tree(self):
        return fingerprint(self.board)

    def read(self, path):
        data = io.BytesIO()
        copy_file(self.board, path, data)
        return data.getvalue()

    def mkdir(self, path):
        self.board.exec("import os; os.mkdir(%r)" % path)

    def rename(self, old, new):
        self.board.exec("import os; os.rename(%r, %r)" % (old, new))

    def remove(self, path, directory=False):
        method = "rmdir" if directory else "remove"
        self.board.exec("import os; os.%s(%r)" % (method, path))

    def write(self, path, data):
        self.board.exec("_at_stage = open(%r, 'wb')" % path)
        try:
            for offset in range(0, len(data), 512):
                chunk = data[offset:offset + 512]
                if self.board.eval("_at_stage.write(%r)" % chunk) != len(chunk):
                    raise IOError("板端短写。")
        finally:
            self.board.exec("_at_stage.close(); del _at_stage")


class InstallTransaction:
    def __init__(self, fs, images, rollback=False):
        self.fs = fs
        self.stage = images.stage
        self.parked = self.stage + ".entry"
        self.entry = self.stage + "/entry"
        self.temp = self.stage + "/part"
        origin, self.goal = (images.installed, images.original) if rollback else (images.original, images.installed)
        self.start = hashes(origin)
        self.end = hashes(self.goal)

    def outside(self, tree):
        return {p: v for p, v in tree.items() if p != self.stage and not p.startswith(self.stage + "/")}

    def check_resume(self, tree):
        for p, v in tree.items():
            if p.startswith(self.stage + "/") and (p not in (self.entry, self.temp) or v is None):
                raise ValueError("维护目录含意外成员。")
        if tree[self.stage] is not None:
            raise ValueError("维护目录身份无效。")
        if self.entry in tree and tree[self.entry] not in (self.start.get(ENTRY), self.end.get(ENTRY)):
            raise ValueError("暂存入口与已知版本不符。")
        current = self.outside(tree)
        for p in current.keys() | self.start.keys() | self.end.keys():
            source = self.start.get(p, MISSING)
            target = self.end.get(p, MISSING)
            observed = current.get(p, MISSING)
            if observed not in (source, target) and not (observed is MISSING and (source != target or p == ENTRY)):
                raise ValueError("文件内容与维护依据不符: " + p)

    def publish(self, path, data, current):
        self.fs.write(self.temp, data)
        if self.fs.tree().get(self.temp) != self.end[path]:
            raise ValueError("上传文件回读不符: " + path)
        if path in current:
            self.fs.remove(path)
        self.fs.rename(self.temp, path)

    def clean(self, tree):
        for path in (self.entry, self.temp):
            if path in tree:
                self.fs.remove(path)
        self.fs.remove(self.stage, directory=True)

    def apply(self):
        tree = self.fs.tree()
        if tree == self.start and tree != self.end and ENTRY in tree:
            self.fs.rename(ENTRY, self.parked)
            tree[self.parked] = tree.pop(ENTRY)
        if self.parked in tree:
            original = dict(tree)
            if ENTRY in original or original.pop(self.stage, None) is not None:
                raise ValueError("暂存入口的文件树不符。")
            original[ENTRY] = original.pop(self.parked)
            if original not in (self.start, self.end):
                raise ValueError("暂存入口与来源树不符。")
            if self.stage not in tree:
                self.fs.mkdir(self.stage)
            self.fs.rename(self.parked, self.entry)
            tree = self.fs.tree()
        current = self.outside(tree)
        if self.stage in tree:
            self.check_resume(tree)
        elif current == self.end:
            return
        elif current != self.start:
            raise ValueError("当前板端文件树与备份或目标不符。")
        else:
            self.fs.mkdir(self.stage)
        if current == self.end:
            self.clean(tree)
            return
        if ENTRY in current:
            if self.entry in tree:
                self.fs.remove(ENTRY)
            else:
                self.fs.rename(ENTRY, self.entry)
            del current[ENTRY]
        for path in sorted(current.keys() - self.end.keys(), key=len, reverse=True):
            self.fs.remove(path, directory=current[path] is None)
        for path, data in sorted(self.goal.items()):
            if path == ENTRY or current.get(path, MISSING) == self.end[path]:
                continue
            if data is None:
                self.fs.mkdir(path)
            else:
                self.publish(path, data, current)
        expected = dict(self.end)
        expected.pop(ENTRY, None)
        if self.outside(self.fs.tree()) != expected:
            raise ValueError("发布入口前文件树校验失败。")
        if ENTRY in self.goal:
            self.publish(ENTRY, self.goal[ENTRY], {})
        tree = self.fs.tree()
        if self.outside(tree) != self.end:
            raise ValueError("发布入口后文件树校验失败。")
        self.clean(tree)
        if self.fs.tree() != self.end:
            raise ValueError("维护目录清理后文件树不符。")

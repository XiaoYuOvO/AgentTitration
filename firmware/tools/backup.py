from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import uuid
from zipfile import ZipFile

from device_files import copy_file, fingerprint


def member(path, directory=False):
    parts = path.split("/")
    if parts[0] or len(parts) < 2 or any(part in ("", ".", "..") or "\\" in part or ":" in part or
                                         "\0" in part for part in parts[1:]):
        raise ValueError("无效的板端绝对路径。")
    return "files" + path + ("/" if directory else "")


def file_ref(stream):
    digest = hashlib.sha256()
    length = 0
    while chunk := stream.read(65536):
        digest.update(chunk)
        length += len(chunk)
    return {"byte_length": length, "sha256": digest.hexdigest()}


def verify_backup(path):
    with ZipFile(path) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        if manifest["format"] != "at-pico-backup.1" or not isinstance(manifest["files"], dict):
            raise ValueError("备份清单格式无效。")
        identity = manifest["board"]
        if not all(identity.get(key) for key in ("machine", "implementation", "version", "platform", "instance_id")):
            raise ValueError("备份缺少设备身份。")
        files = manifest["files"]
        expected = ["manifest.json"]
        for remote, entry in files.items():
            name = member(remote, entry is None)
            expected.append(name)
            parent = remote.rsplit("/", 1)[0]
            if parent and (parent not in files or files[parent] is not None):
                raise ValueError("备份缺少父目录。")
            if entry is None:
                if archive.getinfo(name).file_size:
                    raise ValueError("目录条目含有文件内容。")
            else:
                with archive.open(name) as stream:
                    if file_ref(stream) != entry:
                        raise ValueError("备份文件摘要或长度不符: " + remote)
        if Counter(expected) != Counter(archive.namelist()):
            raise ValueError("备份包含重复、未登记或缺失的成员。")
        return manifest


def backup_board(board, identity, destination):
    destination = Path(destination)
    destination.mkdir(parents=True, exist_ok=True)
    before = fingerprint(board)
    filename = "pico-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ-") + uuid.uuid4().hex + ".zip"
    final = destination / filename
    with TemporaryDirectory(dir=destination) as stage:
        pending = Path(stage) / filename
        entries = {}
        with ZipFile(pending, "x") as archive:
            for path, digest in sorted(before.items()):
                name = member(path, digest is None)
                if digest is None:
                    archive.writestr(name, b"")
                    entries[path] = None
                else:
                    if not re.fullmatch("[0-9a-f]{64}", digest):
                        raise ValueError("板端文件摘要无效。")
                    with archive.open(name, "w") as stream:
                        copy_file(board, path, stream)
                    entries[path] = {"byte_length": archive.getinfo(name).file_size, "sha256": digest}
            manifest = {"format": "at-pico-backup.1", "board": identity, "files": entries}
            archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2).encode())
        if fingerprint(board) != before or verify_backup(pending) != manifest:
            raise ValueError("备份期间板端内容变化或回读不一致。")
        pending.rename(final)
    with final.open("rb") as stream:
        return {"backup": str(final.resolve()), "file_count": sum(x is not None for x in entries.values()),
                **file_ref(stream)}

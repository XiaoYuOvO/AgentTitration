import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[2]
FILES = ("main.py", "app/__init__.py", "app/runtime.py", "app/session.py",
         "drivers/__init__.py", "drivers/host_transport.py", "protocol/__init__.py", "protocol/framing.py", "config/hardware.json")
TARGET = {"format": "at-pico-source.1", "firmware_version": "at-diag.1",
          "machine": "Raspberry Pi Pico with RP2040", "micropython": "1.24.1", "at1_version": "AT1"}


def reference(data):
    return {"byte_length": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def contents(archive):
    if Counter(archive.namelist()) != Counter((*FILES, "manifest.json")):
        raise ValueError("成员集合与诊断包文件清单不符。")
    if any(i.file_size > 256 * 1024 for i in archive.infolist()):
        raise ValueError("诊断包成员超出目标文件大小。")
    manifest = json.loads(archive.read("manifest.json"))
    if any(manifest.get(k) != v for k, v in TARGET.items()) or not re.fullmatch("[0-9a-f]{40}", manifest["git_commit"]):
        raise ValueError("目标固件或提交标识无效。")
    members = {name: archive.read(name) for name in FILES}
    if {path: reference(data) for path, data in members.items()} != manifest["files"]:
        raise ValueError("成员长度或摘要不符。")
    profile = json.loads(members["config/hardware.json"])
    if profile != {"schema_version": 1, "profile_version": 1, "hardware_verified": False}:
        raise ValueError("诊断配置必须关闭硬件能力。")
    for path, data in members.items():
        if path.endswith(".py"):
            compile(data, path, "exec")
    return manifest, members


def verify(path):
    with ZipFile(path) as archive:
        manifest, _ = contents(archive)
        return manifest


def build(revision, destination):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=ROOT)
    commit = git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode("ascii").strip()
    members = {path: git("show", commit + ":firmware/" + path) for path in FILES}
    manifest = {**TARGET, "git_commit": commit, "files": {p: reference(data) for p, data in members.items()}}
    destination = Path(destination)
    destination.mkdir(parents=True, exist_ok=True)
    target = destination / ("at-diag.1-" + commit[:12] + ".zip")
    with TemporaryDirectory(dir=destination) as name:
        stage = Path(name)
        candidate = stage / target.name
        with ZipFile(candidate, "x") as archive:
            for path, data in members.items():
                archive.writestr(ZipInfo(path), data)
            archive.writestr(ZipInfo("manifest.json"), json.dumps(manifest, sort_keys=True, indent=2).encode())
        with ZipFile(candidate) as archive:
            checked, _ = contents(archive)
            unpacked = stage / "readback"
            archive.extractall(unpacked)
            if checked != manifest or any((unpacked / p).read_bytes() != data for p, data in members.items()):
                raise ValueError("独立解压校验失败。")
        if target.exists():
            if target.read_bytes() != candidate.read_bytes():
                raise FileExistsError("已有同名包的内容不同。")
        else:
            candidate.rename(target)
    return {"package": str(target.resolve()), **reference(target.read_bytes()), "git_commit": commit}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="action", required=True)
    make = commands.add_parser("build-package")
    make.add_argument("--revision", default="HEAD")
    make.add_argument("--destination", required=True)
    check = commands.add_parser("verify-package")
    check.add_argument("path")
    args = parser.parse_args()
    result = build(args.revision, args.destination) if args.action == "build-package" else verify(args.path)
    print(json.dumps(result, indent=2, ensure_ascii=False))

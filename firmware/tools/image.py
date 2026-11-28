import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[2]
ENTRIES = {"boot.py", "main.py", "runtime.py"}
MODULES = {
    "at1": (
        "__init__",
        "session",
        "device",
        "wire",
        "inspection",
        "movement",
        "home_sample",
        "prepare",
        "stopping",
    ),
    "devices": ("__init__", "board", "configuration", "operations", "physical", "simulator"),
    "transport": ("__init__", "bridge", "composite", "lines"),
}
CONTENTS = (
    ENTRIES
    | {"config/hardware.json", "config/runtime.json"}
    | {folder + "/" + name + ".py" for folder, names in MODULES.items() for name in names}
)


def application_path(name):
    return name in CONTENTS


def digest(data):
    return hashlib.sha256(data).hexdigest()


def checked_version(value):
    if not isinstance(value, str) or not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", value):
        raise ValueError("Invalid firmware release version")
    return value


def build(files, revision, destination, version=None):
    members = {}
    for name, data in sorted(files.items()):
        if not application_path(name):
            raise ValueError(name)
        if name.endswith(".py"):
            compile(data, name, "exec")
        members[name] = {"sha256": digest(data), "bytes": len(data)}
    if set(files) != CONTENTS or json.loads(files["config/runtime.json"]) != {
        "schema_version": 1,
        "mode": "simulation",
    }:
        raise ValueError("Missing entry or invalid defaults")
    manifest = {
        "format": "at-runtime.1",
        "at1_version": "AT1",
        "revision": revision,
        "board": "Raspberry Pi Pico with RP2040",
        "micropython": [1, 24, 1],
        "files": members,
    }
    if version is not None:
        manifest["version"] = checked_version(version)
    with ZipFile(destination, "x") as out:
        for name, data in sorted(files.items()):
            out.writestr(ZipInfo(name), data)
        out.writestr(ZipInfo("manifest.json"), json.dumps(manifest, sort_keys=True).encode())
    return read(destination)[0]


def read(path):
    with ZipFile(path) as z:
        manifest = json.loads(z.read("manifest.json"))
        if "version" in manifest:
            checked_version(manifest["version"])
        if manifest["format"] != "at-runtime.1" or len(z.namelist()) != len(set(z.namelist())):
            raise ValueError("Invalid firmware archive")
        if (
            manifest.get("board") != "Raspberry Pi Pico with RP2040"
            or manifest.get("micropython") != [1, 24, 1]
            or manifest.get("at1_version") != "AT1"
        ):
            raise ValueError("Unsupported firmware target")
        members = manifest["files"]
        if set(z.namelist()) != set(members) | {"manifest.json"} or set(members) != CONTENTS:
            raise ValueError("Incomplete firmware archive")
        files = {}
        for name, ref in members.items():
            if not application_path(name) or z.getinfo(name).file_size > 262144:
                raise ValueError(name)
            data = z.read(name)
            if len(data) != ref["bytes"] or digest(data) != ref["sha256"]:
                raise ValueError("Corrupt firmware member " + name)
            files[name] = data
        if json.loads(files["config/runtime.json"]) != {
            "mode": "simulation",
            "schema_version": 1,
        }:
            raise ValueError("Incomplete firmware")
        return manifest, files


def from_git(revision, path):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=ROOT)

    commit = (
        git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode().strip()
    )
    files = {}
    version = None
    for source in (
        git("ls-tree", "-r", "--name-only", commit, "--", "firmware").decode().splitlines()
    ):
        name = source[len("firmware/") :]
        if name == "VERSION":
            version = git("show", commit + ":" + source).decode("ascii").strip()
        elif application_path(name):
            files[name] = git("show", commit + ":" + source)
    return build(files, commit, path, version)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("archive", type=Path)
    parser.add_argument("--revision")
    args = parser.parse_args()
    manifest = from_git(args.revision, args.archive) if args.revision else read(args.archive)[0]
    print(manifest["format"], manifest["revision"], len(manifest["files"]))

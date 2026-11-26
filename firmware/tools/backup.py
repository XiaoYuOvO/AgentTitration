import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED

from file_manager import LEGACY_DIRS, LEGACY_FILES, filesystem, publish, reboot, remove_legacy_files
from image import application_path


def snapshot(device):
    tree = {}

    def visit(parent):
        for item in device.fs_listdir(parent):
            path = parent.rstrip("/") + "/" + item.name
            if item.st_mode & 0x4000:
                tree[path] = None
                visit(path)
            else:
                tree[path] = device.fs_readfile(path)

    visit("/")
    return tree


def target(device):
    machine, version = device.eval(
        "(__import__('os').uname().machine,list(__import__('sys').implementation.version[:3]))"
    )
    return dict(machine=machine, version=version, instance_id=device.instance_id)


def metadata(data):
    return (
        None
        if data is None
        else dict(byte_length=len(data), sha256=hashlib.sha256(data).hexdigest())
    )


def read(path):
    with ZipFile(path) as archive:
        header = json.loads(archive.read("manifest.json"))
        if header["format"] != "at-pico-backup.1":
            raise ValueError("Unknown backup format")
        tree = {}
        expected = {"manifest.json"}
        for key, definition in header["files"].items():
            if (
                not key.startswith("/")
                or key.startswith("//")
                or key == "/"
                or "\\" in key
                or ".." in PurePosixPath(key).parts
                or str(PurePosixPath(key)) != key
            ):
                raise ValueError("Unsafe backup path")
            name = "files" + key + ("/" if definition is None else "")
            expected.add(name)
            data = None if definition is None else archive.read(name)
            if metadata(data) != definition:
                raise ValueError("Backup digest mismatch: " + key)
            tree[key] = data
        if expected != set(archive.namelist()) or len(expected) != len(archive.namelist()):
            raise ValueError("Unexpected backup members")
        return header["board"], tree


def create(device, path):
    if path.exists():
        raise FileExistsError(path)
    tree = snapshot(device)
    info = target(device)
    with TemporaryDirectory(dir=path.parent) as folder:
        temporary = Path(folder) / "snapshot.zip"
        with ZipFile(temporary, "x", ZIP_DEFLATED) as archive:
            for name, data in tree.items():
                archive.writestr("files" + name + ("/" if data is None else ""), data or b"")
            archive.writestr(
                "manifest.json",
                json.dumps(
                    dict(
                        format="at-pico-backup.1",
                        board=info,
                        files={name: metadata(data) for name, data in tree.items()},
                    )
                ),
            )
        if read(temporary) != (info, tree) or snapshot(device) != tree:
            raise OSError("Backup verification failed")
        with path.open("xb") as out:
            out.write(temporary.read_bytes())


def without_legacy(tree):
    retained = {name: data for name, data in tree.items() if name not in LEGACY_FILES}
    for name in LEGACY_DIRS:
        if name in retained and not any(entry.startswith(name + "/") for entry in retained):
            del retained[name]
    return retained


def restore(device, path):
    info, tree = read(path)
    if any(info.get(key) != value for key, value in target(device).items()):
        raise ValueError("Backup does not match this device")
    if LEGACY_FILES.intersection(tree):
        manifest = json.loads(tree.get("/manifest.json") or "{}")
        if manifest.get("format") != "at-runtime.1":
            raise ValueError("Retired firmware backup is available for offline inspection only")
    tree = without_legacy(tree)
    current = without_legacy(snapshot(device))
    extras = set(current) - set(tree)
    owned_dirs = {"/at1", "/transport", "/devices", "/config"}
    for item in extras:
        base = item.removesuffix(".upload")
        if not (application_path(base[1:]) or item in owned_dirs or base == "/manifest.json"):
            raise ValueError("Additional user file: " + item)
    publish(device, "main.py", b"")
    publish(device, "boot.py", b"")
    remove_legacy_files(device)
    extras.update({"/boot.py", "/main.py"} - set(tree))
    for name in sorted(extras, key=lambda n: -n.count("/")):
        if name in ("/boot.py", "/main.py"):
            continue
        if current[name] is None:
            device.fs_rmdir(name)
        else:
            device.fs_rmfile(name)
    for name, data in sorted(tree.items()):
        if data is None:
            if not device.fs_exists(name):
                device.fs_mkdir(name)
        elif name not in ("/boot.py", "/main.py"):
            publish(device, name, data)
    for name in ("/boot.py", "/main.py"):
        if name in tree:
            publish(device, name, tree[name])
        else:
            device.fs_rmfile(name)
    if snapshot(device) != tree:
        raise IOError("Restored tree differs from backup")
    reboot(device)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("backup", "verify", "restore"))
    parser.add_argument("archive", type=Path)
    parser.add_argument("--port")
    args = parser.parse_args()
    if args.action == "verify":
        info, files = read(args.archive)
        print(info["machine"], info["instance_id"], len(files))
    else:
        if not args.port:
            parser.error("--port required")
        with filesystem(args.port) as device:
            (create if args.action == "backup" else restore)(device, args.archive)

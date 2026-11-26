import argparse
import json
from pathlib import Path
from file_manager import filesystem, publish, reboot, remove_legacy_files
from image import read, ROOT
import sys

sys.path.insert(0, str(ROOT / "firmware"))
from devices.configuration import checked_mode, Profile


def install(device, manifest, files, replace_hardware=False):
    identity = device.eval(
        "(__import__('os').uname().machine, list(__import__('sys').implementation.version[:3]))"
    )
    if identity[0] != manifest["board"] or identity[1] != manifest["micropython"]:
        raise ValueError("Wrong MicroPython target")
    preserved = set()
    if device.fs_exists("/config/runtime.json"):
        checked_mode(json.loads(device.fs_readfile("/config/runtime.json")))
        preserved.add("config/runtime.json")
    if device.fs_exists("/config/hardware.json"):
        config = json.loads(device.fs_readfile("/config/hardware.json"))
        for mode in ("simulation", "field"):
            Profile(config, mode)
        if not replace_hardware:
            preserved.add("config/hardware.json")
    # A reset during a partial installation leaves the built-in file manager available.
    publish(device, "main.py", b"")
    publish(device, "boot.py", b"")
    for folder in sorted({name.split("/")[0] for name in files if "/" in name}):
        if not device.fs_exists("/" + folder):
            device.fs_mkdir("/" + folder)
    for name, data in files.items():
        if name in ("boot.py", "main.py") or name in preserved:
            continue
        publish(device, name, data)
    remove_legacy_files(device)
    publish(device, "manifest.json", json.dumps(manifest, sort_keys=True).encode())
    publish(device, "boot.py", files["boot.py"])
    publish(device, "main.py", files["main.py"])
    reboot(device)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", required=True)
    parser.add_argument(
        "--backup", required=True, type=Path, help="New path for a verified pre-install backup"
    )
    parser.add_argument("archive", type=Path)
    parser.add_argument("--replace-hardware", action="store_true", help="Install the hardware profile from the archive")
    args = parser.parse_args()
    manifest, files = read(args.archive)
    with filesystem(args.port) as board:
        from backup import create

        create(board, args.backup)
        install(board, manifest, files, args.replace_hardware)

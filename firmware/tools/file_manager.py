import argparse
import hashlib
import json
import time
from contextlib import contextmanager


from ownership import own_management
from mpremote.transport_serial import SerialTransport
from serial.tools import list_ports


def resolve(identifier):
    hits = [
        p.device
        for p in list_ports.comports()
        if identifier.upper() in (p.device.upper(), p.hwid.upper())
    ]
    if len(hits) != 1:
        raise ValueError("Select a connected MicroPython management port")
    return hits[0]


@contextmanager
def filesystem(identifier):
    port = resolve(identifier)
    with own_management(port) as identity:
        device = SerialTransport(port, wait=0)
        device.instance_id = identity
        try:
            device.enter_raw_repl(soft_reset=False)
            yield device
        finally:
            try:
                if device.in_raw_repl:
                    device.exit_raw_repl()
            finally:
                device.close()


def publish(device, name, data):
    path = "/" + name.lstrip("/")
    temporary = path + ".upload"
    if device.fs_exists(path) and device.fs_readfile(path) == data:
        return
    device.fs_writefile(temporary, data)
    if hashlib.sha256(device.fs_readfile(temporary)).digest() != hashlib.sha256(data).digest():
        raise IOError("Upload readback failed: " + path)
    device.exec("import os; os.rename(%r,%r)" % (temporary, path))


def reboot(device):
    device.exit_raw_repl()
    time.sleep(0.15)
    device.serial.write(b"\x04")
    device.serial.flush()


def select_mode(device, mode):
    publish(device, "config/runtime.json", json.dumps({"schema_version": 1, "mode": mode}).encode())
    reboot(device)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", required=True)
    parser.add_argument("mode", choices=["simulation", "field", "passthrough"])
    args = parser.parse_args()
    with filesystem(args.port) as device:
        select_mode(device, args.mode)

import ctypes
from ctypes import wintypes
import hashlib
import json
import os
import subprocess
from contextlib import contextmanager, ExitStack

from serial.tools import list_ports


def instances():
    command = (
        "Get-CimInstance Win32_PnPEntity -Filter \"PNPClass='Ports'\" | "
        "Where-Object { $_.Present -and $_.Name -match '\\((COM[0-9]+)\\)$' } | "
        "ForEach-Object { [pscustomobject]@{port=$matches[1]; id=$_.DeviceID} } | ConvertTo-Json -Compress"
    )
    raw = subprocess.check_output(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command],
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    data = json.loads(raw) if raw.strip() else []
    return {
        item["port"].upper(): item["id"].upper()
        for item in ([data] if isinstance(data, dict) else data)
    }


@contextmanager
def mutex(instance):
    lib = ctypes.WinDLL("kernel32", use_last_error=True)
    create = lib.CreateMutexW
    create.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
    create.restype = wintypes.HANDLE
    wait = lib.WaitForSingleObject
    wait.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    wait.restype = wintypes.DWORD
    release, close = lib.ReleaseMutex, lib.CloseHandle
    for call in (release, close):
        call.argtypes = [wintypes.HANDLE]
        call.restype = wintypes.BOOL
    name = "Global\\AT.Device." + hashlib.sha256(instance.upper().encode()).hexdigest()
    handle = create(None, False, name)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        if wait(handle, 0) not in (0, 128):
            raise OSError("Pico occupied: " + instance)
        try:
            yield
        finally:
            release(handle)
    finally:
        close(handle)


@contextmanager
def own_management(port):
    ports = list(list_ports.comports())
    selected = next((p for p in ports if p.device.upper() == port.upper()), None)
    if (
        selected is None
        or not selected.serial_number
        or (selected.vid, selected.pid) != (0x2E8A, 5)
    ):
        raise ValueError("Select the Pico management interface")
    if os.name != "nt":
        yield selected.serial_number
        return
    identities = instances()
    key = identities[port.upper()]
    if "&MI_02" in key:
        raise ValueError("Selected the business interface")
    same = [
        identities[p.device.upper()] for p in ports if p.serial_number == selected.serial_number
    ]
    with ExitStack() as stack:
        for instance in sorted(set(same)):
            stack.enter_context(mutex(instance))
        if instances().get(port.upper()) != key:
            raise OSError("Port binding changed")
        yield key


@contextmanager
def business_port(port, **options):
    import serial

    if os.name != "nt":
        with serial.Serial(port, 115200, **options) as link:
            yield link, port
        return
    key = instances()[port.upper()]
    with mutex(key), serial.Serial(port, 115200, **options) as link:
        if instances().get(port.upper()) != key:
            raise OSError("Port binding changed")
        yield link, key

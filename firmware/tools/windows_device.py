import ctypes
from ctypes import wintypes
from contextlib import contextmanager
import hashlib
import re
import uuid
import winreg

from serial.tools import list_ports_windows as setup


def canonical_id(value):
    return value.translate(str.maketrans("abcdefghijklmnopqrstuvwxyz", "ABCDEFGHIJKLMNOPQRSTUVWXYZ"))


def connected_ports():
    guid = setup.GUID.from_buffer_copy(uuid.UUID("4d36e978-e325-11ce-bfc1-08002be10318").bytes_le)
    devices = setup.SetupDiGetClassDevs(ctypes.byref(guid), None, None, setup.DIGCF_PRESENT)
    if devices == ctypes.c_void_p(-1).value:
        raise ctypes.WinError()
    try:
        info = setup.SP_DEVINFO_DATA()
        info.cbSize = ctypes.sizeof(info)
        index = 0
        ports = []
        while setup.SetupDiEnumDeviceInfo(devices, index, ctypes.byref(info)):
            index += 1
            instance = ctypes.create_unicode_buffer(256)
            if not setup.SetupDiGetDeviceInstanceId(devices, ctypes.byref(info), instance, len(instance), None):
                raise ctypes.WinError()
            key = setup.SetupDiOpenDevRegKey(devices, ctypes.byref(info), setup.DICS_FLAG_GLOBAL,
                                             0, setup.DIREG_DEV, winreg.KEY_QUERY_VALUE)
            if key == ctypes.c_void_p(-1).value:
                raise ctypes.WinError()
            try:
                name, _ = winreg.QueryValueEx(key, "PortName")
            except FileNotFoundError:
                continue
            finally:
                setup.RegCloseKey(key)
            if re.fullmatch(r"COM[0-9]+", name, re.ASCII | re.IGNORECASE):
                ports.append({"port": name.upper(), "instance_id": canonical_id(instance.value)})
        error = ctypes.GetLastError()
        if error != 259:
            raise ctypes.WinError(error)
        return ports
    finally:
        setup.SetupDiDestroyDeviceInfoList(devices)


def verify_binding(port, instance):
    expected = {"port": port.upper(), "instance_id": canonical_id(instance)}
    matching = [row for row in connected_ports() if row["port"] == expected["port"]
                or row["instance_id"] == expected["instance_id"]]
    if matching != [expected]:
        raise ValueError("端口与设备实例 ID 无法唯一匹配。")


@contextmanager
def device_lock(instance):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateMutexW
    create.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
    create.restype = wintypes.HANDLE
    wait = kernel.WaitForSingleObject
    wait.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    wait.restype = wintypes.DWORD
    kernel.ReleaseMutex.argtypes = kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    digest = hashlib.sha256(canonical_id(instance).encode("utf-8")).hexdigest()
    handle = create(None, False, "Global\\AT.Device." + digest)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        result = wait(handle, 0)
        if result == 258:
            raise RuntimeError("设备已被占用。")
        if result not in (0, 128):
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            yield
        finally:
            if not kernel.ReleaseMutex(handle):
                raise ctypes.WinError(ctypes.get_last_error())
    finally:
        kernel.CloseHandle(handle)

import os
from pathlib import Path
import subprocess
import sys
import unittest
import uuid


@unittest.skipUnless(sys.platform == "win32", "Windows device mutex")
class DeviceLockTests(unittest.TestCase):
    def test_other_process_cannot_take_mutex_until_release(self):
        tools = str(Path(__file__).resolve().parents[1] / "tools")
        sys.path.insert(0, tools)
        from windows_device import device_lock
        instance = "AT-TEST-" + uuid.uuid4().hex
        environment = {**os.environ, "PYTHONPATH": os.pathsep.join([tools, os.environ.get("PYTHONPATH", "")])}
        check = [sys.executable, "-B", "-c", """
import sys
from windows_device import device_lock
try:
    with device_lock(sys.argv[1]):
        pass
except RuntimeError as e:
    if str(e) != '设备已被占用。':
        raise
    sys.exit(7)
""", instance.lower()]
        with device_lock(instance):
            self.assertEqual(subprocess.run(check, env=environment, timeout=10).returncode, 7)
        self.assertEqual(subprocess.run(check, env=environment, timeout=10).returncode, 0)

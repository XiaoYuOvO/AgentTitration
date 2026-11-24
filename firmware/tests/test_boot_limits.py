import io
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from boot_check import inspect_protocol


class BootLimitsTests(unittest.TestCase):
    def test_each_limit_is_checked_before_first_query(self):
        challenge = "a" * 32
        limits = ["512", "2", "3000", "60000"]
        for index in range(len(limits)):
            for invalid in ("0", str(int(limits[index]) + 1)):
                values = limits.copy()
                values[index] = invalid
                data = "NONE,N,SW,%s,at-diag.1,1,0,SYNCED,UNARMED,2,0,NONE,0,0,0,NONE," % challenge
                fields = ["AT1", "R", "0", "OK", data + ",".join(values)]
                with patch("boot_check.secrets.token_hex", return_value=challenge), \
                        patch("boot_check.receive", return_value=(fields, "")) as receive:
                    with self.assertRaisesRegex(ValueError, "握手"):
                        inspect_protocol(io.BytesIO(), "at-diag.1", fresh=True)
                    self.assertEqual(receive.call_count, 1)

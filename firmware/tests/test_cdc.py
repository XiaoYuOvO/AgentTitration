import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.session import DiagnosticSession
from drivers.host_transport import IN, OUT, UsbLink
from protocol.framing import FrameDecoder, encode_frame


def packet(number, code, data):
    return encode_frame(("Q", number, code, data), 512)


class Endpoints:
    def __init__(self):
        self.transfers = {}
        self.busy = False

    def submit_xfer(self, ep, data):
        if self.busy:
            return False
        assert ep not in self.transfers
        self.transfers[ep] = data
        return True


class CdcTests(unittest.TestCase):
    def setUp(self):
        self.usb = Endpoints()
        self.session = DiagnosticSession(512, 3000)
        self.link = UsbLink(self.usb, FrameDecoder(512), self.session, encode_frame)
        self.link.opened(b"")
        self.dtr(1)
        self.now = 0

    def dtr(self, value):
        self.link.control(3, bytes([0x21, 0x22, value, 0, 0, 0, 0, 0]))

    def step(self):
        self.link.step(self.now)

    def deliver(self, data):
        self.step()
        buf = self.usb.transfers.pop(OUT)
        buf[:len(data)] = data
        self.link.completed(OUT, 0, len(data))
        self.step()

    def drain(self, short=63):
        output = bytearray()
        for _ in range(1000):
            self.step()
            if IN not in self.usb.transfers:
                break
            data = self.usb.transfers.pop(IN)[:short]
            output.extend(data)
            self.link.completed(IN, 0, len(data))
        return list(FrameDecoder(512).push(output))

    def sync(self):
        self.deliver(packet(0, "SYNC", "a" * 32))
        self.assertEqual(self.drain(7)[0][2], "OK")

    def test_pressure_preserves_short_writes_and_orders_timeout_before_later_request(self):
        self.sync()
        self.deliver(packet(1, "PING", "-") + packet(2, "PING", "-"))
        first = self.usb.transfers.pop(IN)
        self.link.completed(IN, 1, 0)
        self.usb.busy = True
        self.now = 5000
        self.step()
        self.assertFalse(self.session.synced)
        self.assertEqual(self.usb.transfers, {})
        self.usb.busy = False
        self.step()
        self.assertEqual(self.usb.transfers[IN], first)
        replies = self.drain(3)
        self.assertEqual([r[:3] for r in replies], [("A", 1, "REGISTERED"), ("R", 1, "OK"),
                                                   ("E", 0, "ERROR"), ("E", 0, "ERROR")])
        self.assertEqual([r[3].split(",")[0] for r in replies[2:]], ["HEARTBEAT_TIMEOUT", "NEED_SYNC"])
        self.assertEqual(self.session.last_id, 1)

    def test_reopen_discards_partial_request_and_requires_sync(self):
        self.sync()
        self.deliver(packet(1, "PING", "-")[:8])
        self.dtr(0)
        self.dtr(1)
        self.deliver(packet(1, "PING", "-"))
        self.assertTrue(self.drain()[0][3].startswith("NEED_SYNC,1,1,"))
        self.sync()

    def test_old_completion_cannot_advance_new_reply(self):
        self.sync()
        self.deliver(packet(1, "PING", "-"))
        old = self.usb.transfers.pop(IN)
        self.link.control(3, bytes([0x21, 0x20, 0, 0, 0, 0, 7, 0]))
        self.step()
        self.link.completed(IN, 0, len(old))
        self.deliver(packet(2, "PING", "-"))
        self.assertTrue(self.drain()[0][3].startswith("NEED_SYNC,2,2,"))
        self.sync()
        self.assertEqual(self.session.last_id, 1)

    def test_reopen_finishes_fragment_before_sync_and_bus_reset_releases_endpoints(self):
        self.deliver(packet(0, "SYNC", "a" * 32))
        prefix = self.usb.transfers.pop(IN)
        self.dtr(0)
        self.dtr(1)
        self.link.completed(IN, 0, len(prefix))
        self.step()
        suffix = self.usb.transfers.pop(IN)
        self.link.completed(IN, 0, len(suffix))
        self.assertEqual(list(FrameDecoder(512).push(prefix + suffix))[0][2], "OK")
        self.deliver(packet(1, "PING", "-"))
        self.usb.transfers.clear()
        self.link.reset()
        self.link.opened(b"")
        self.dtr(1)
        self.deliver(packet(1, "PING", "-"))
        self.assertTrue(self.drain()[0][3].startswith("NEED_SYNC,1,1,"))

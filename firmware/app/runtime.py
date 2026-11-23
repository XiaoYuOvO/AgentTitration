import json
import time

from app.session import DiagnosticSession
from drivers.host_transport import UsbLink
from protocol.framing import FrameDecoder, encode_frame


def run():
    with open("/config/hardware.json") as stream:
        profile = json.load(stream)
    if profile != {"schema_version": 1, "profile_version": 1, "hardware_verified": False}:
        raise ValueError("unsupported diagnostic profile")
    session = DiagnosticSession(512, 3000, time.ticks_diff)
    link = UsbLink(FrameDecoder(session.frame_limit), session, encode_frame)
    while True:
        link.step()

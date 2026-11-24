import json
from pathlib import Path

from install_image import BoardFiles, package_files, verify_files


def start_field(board, package, instance, replay=False, profile_path=None):
    manifest, files = package_files(package)
    if manifest["firmware_version"] != "at-diag.1":
        raise ValueError("需要已验收的诊断包。")
    verify_files(BoardFiles(board), files)
    root = Path(__file__).resolve().parents[1]
    modules = ["drivers/four_axis", "drivers/axis_cycle", "app/bench_motion", "app/execution_session", "app/field_profile",
               "app/field_session", "drivers/host_transport"]
    if replay:
        modules.insert(1, "drivers/replay_uart")
    skip = tuple("from " + m.replace("/", ".") + " import " for m in modules)
    for module in modules:
        source = (root / (module + ".py")).read_text(encoding="utf8")
        lines = [line for line in source.splitlines() if not line.startswith(skip)]
        _, error = board.exec_raw("\n".join(lines) + "\nimport gc\ngc.collect()")
        if error:
            raise RuntimeError(error.decode())
    identity = "at-replay.1" if replay else "at-field.1"
    profile = json.loads(Path(profile_path).read_text(encoding="utf8")) if profile_path else None
    source = """
import time, machine
from protocol.framing import FrameDecoder, encode_frame
instance, identity, replay, profile = %r, %r, %r, %r
if profile is None:
    profile = read_only_profile(instance, identity)
checked_profile(profile, instance, replay)
buses = {}
for name, cfg in profile["boards"].items():
    buses[name] = FourAxisBus(ReplayUart(), cfg["address"], time.ticks_diff) if replay else open_bus(name, cfg["address"], cfg["baud"], time.ticks_diff)
session = FieldSession(time.ticks_diff, buses, profile)
link = UsbLink(machine.USBDevice(), FrameDecoder(session.frame_limit), session, encode_frame)
""" % (instance, identity, replay, profile)
    _, error = board.exec_raw(source)
    if error:
        raise RuntimeError(error.decode())
    board.exec_raw_no_follow("""
time.sleep_ms(350)
try:
    link.start()
    while not link.maintenance:
        link.step(time.ticks_ms())
        time.sleep_ms(1)
finally:
    for bus in buses.values():
        if hasattr(bus.uart, 'deinit'):
            bus.uart.deinit()
    link.restore_repl()
""")
    board.in_raw_repl = False
    return {"firmware_version": identity, "instance_id": instance, "replay": replay}

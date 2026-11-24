import json
from pathlib import Path

from install_image import BoardFiles, package_files, verify_files


def load_modules(board, package, modules):
    manifest, files = package_files(package)
    if manifest["firmware_version"] != "at-diag.1":
        raise ValueError("需要已验收的诊断包。")
    verify_files(BoardFiles(board), files)
    root = Path(__file__).resolve().parents[1]
    skip = tuple("from " + m.replace("/", ".") + " import " for m in modules)
    for module in modules:
        source = (root / (module + ".py")).read_text(encoding="utf8")
        lines = [line for line in source.splitlines() if not line.startswith(skip)]
        _, error = board.exec_raw("\n".join(lines) + "\nimport gc\ngc.collect()")
        if error:
            raise RuntimeError(error.decode())


def run_maintenance(board, args, instance):
    permit = json.loads(Path(args.permit).read_text(encoding="utf8"))
    if not (permit["identity"] == ("at-replay.1" if args.replay else "at-field.1") and permit["instance"] == instance
            and permit["board"] == args.controller and permit["axis"] == args.axis
            and permit["direction"] == (1 if args.steps > 0 else -1) and 0 < abs(args.steps) <= permit["max_steps"]
            and 0 < args.speed <= permit["max_speed"] and 0 < args.timeout_ms <= permit["max_ms"]
            and permit["dialect"] == "echo-csv-crlf-v1" and permit["sample"] and permit["safe_stop"]
            and permit["trigger"] in (0, 1) and permit["address"] in range(65535)):
        raise ValueError("许可与本次单轴参数或绑定设备不符。")
    mods = ["drivers/four_axis", "drivers/axis_cycle", "app/maintenance_axis"]
    if args.replay:
        mods.insert(1, "drivers/replay_uart")
    load_modules(board, args.package, mods)
    source = """
import time, json
bus = FourAxisBus(ReplayUart(), %r, time.ticks_diff) if %r else open_bus(%r, %r, %r, time.ticks_diff)
try:
    print(json.dumps(maintenance_axis(bus, %r, %r, %r, %r, %r, time, z_descent=%r)))
finally:
    if hasattr(bus.uart, 'deinit'):
        bus.uart.deinit()
""" % (permit["address"], args.replay, args.controller, permit["address"], permit["baud"],
       args.axis, args.steps, args.speed, args.timeout_ms, permit["trigger"], permit.get("z_descent"))
    board.exec_raw_no_follow(source)
    try:
        output, error = board.follow(max(10, (args.timeout_ms + 999) // 1000 + 3))
    except KeyboardInterrupt:
        board.serial.write(b"\x03")
        output, error = board.follow(3)
    if error:
        raise RuntimeError(error.decode())
    return dict(json.loads(output), instance=instance, board=args.controller, axis=args.axis, replay=args.replay)


def load_field(board, package, replay):
    modules = ["drivers/four_axis", "drivers/axis_cycle", "app/bench_motion", "app/execution_session", "app/field_profile",
               "app/field_motion", "app/field_session", "drivers/host_transport"]
    if replay:
        modules.insert(1, "drivers/replay_uart")
    load_modules(board, package, modules)


def check_replay(board, package):
    from bench import restore_diagnostic
    try:
        load_field(board, package, True)
        source = Path(__file__).with_name("field_replay_check.py").read_text(encoding="utf8")
        output, error = board.exec_raw(source + "\nimport json\nprint(json.dumps(replay_checks()))")
        if error:
            raise RuntimeError(error.decode())
        return json.loads(output)
    finally:
        restore_diagnostic(board, package)


def start_field(board, package, instance, replay=False, profile_path=None):
    load_field(board, package, replay)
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
    if replay and name == "B2" and sorted(n for n, a in profile["axes"].items() if a["board"] == name) == ["SYRINGE"]:
        buses[name] = SyringeReplayBus(cfg["address"], time.ticks_diff)
    else:
        buses[name] = FourAxisBus(ReplayUart(), cfg["address"], time.ticks_diff) if replay else open_bus(name, cfg["address"], cfg["baud"], time.ticks_diff)
pwm = None
def valve_output(pulse):
    global pwm
    if not replay:
        if pwm is None:
            pwm = machine.PWM(machine.Pin(2), freq=50, duty_u16=(pulse * 65535 // 20000))
        else:
            pwm.duty_u16(pulse * 65535 // 20000)
    return time.ticks_ms()
session = FieldSession(time.ticks_diff, buses, profile, valve_output if profile.get("valve") else None)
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
    if session.transaction or session.enabled or (session.query and session.query_rec.op == "ENABLE"):
        if session.query:
            session.interrupt_query()
        session.revoke()
        session.transaction = session.transaction or MotionTransaction(session, [], time.ticks_ms())
        session.transaction.stop("STOP", time.ticks_ms())
        while session.transaction:
            session.advance(time.ticks_ms())
            time.sleep_ms(1)
    if pwm is not None:
        pwm.deinit()
    for bus in buses.values():
        if hasattr(bus.uart, 'deinit'):
            bus.uart.deinit()
    link.restore_repl()
""")
    board.in_raw_repl = False
    return {"firmware_version": identity, "instance_id": instance, "replay": replay}

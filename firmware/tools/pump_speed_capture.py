if __name__ == "__main__":
    import sys
    from pathlib import Path

    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from at1.device import Device
from at1.movement import Travel
from at1.wire import require
from devices.board import Exchange
from devices.configuration import Profile, read_json, read_mode
from devices.operations import BoardStop, Controller, Done, Job, Wait
from devices.physical import Valve, open_uarts


class SampledPumpTravel(Travel):
    def __init__(self, device, axis, delta, speed, clock, samples):
        super().__init__(device, "PMOVE", [axis], [delta], [speed])
        self.clock = clock
        self.samples = samples

    def wait_for_run(self, channels):
        origin = self.before[0]
        target = origin + self.deltas[0]
        while True:
            states = yield self.board.query("ALLRunStatus")
            require(states[0] in (1, 3) and not any(states[1:]), "BOARD_FAULT")
            before_query = self.clock.ticks_us()
            counts = yield self.board.query("ALLPulse")
            self.samples.append([before_query, self.clock.ticks_us(), counts[0]])
            require(
                min(origin, target) <= counts[0] <= max(origin, target)
                and counts[1:] == self.before[1:],
                "COUNT_MISMATCH",
            )
            if states[0] == 1:
                return
            yield Wait(50)


def run_job(device, clock, steps, timeout_ms):
    job = Job(None, steps, clock.ticks_ms(), timeout_ms, clock.ticks_diff)
    while True:
        device.now = clock.ticks_ms()
        result = job.advance(device.now)
        if result is not None:
            return result.data
        clock.sleep_ms(1)


def read_idle(board):
    states = yield board.query("ALLRunStatus")
    faults = yield board.query("Error_Value")
    require(not any(states) and not any(faults), "BOARD_FAULT")
    counts = yield board.query("ALLPulse")
    yield Done(counts)


def enable_pump(board):
    yield board.write("ENABLE", 0)
    states = yield board.query("ALLRunStatus")
    require(states == (1, 0, 0, 0, 0), "BOARD_FAULT")
    yield Done(None)


def capture_stroke(
    profile, board, valve, clock, start, minimum, maximum, delta, speed, timeout_ms, valve_us
):
    axis = profile.axes["SYRINGE"]
    target = start + delta
    require(
        0 < abs(delta) <= axis.max_delta and 0 < speed <= axis.speed
        and 0 < timeout_ms <= 60000 and valve_us in profile.valves
        and -2147483648 <= minimum <= min(start, target)
        and max(start, target) <= maximum <= 2147483647
        and maximum - minimum <= axis.upper - axis.lower,
        "OUT_OF_RANGE",
    )
    device = Device(profile, {"B2": board}, valve, clock.ticks_diff)
    before = run_job(device, clock, read_idle(board), 1200)
    require(before[0] == start, "REFERENCE_CHANGED")
    axis.counts = (start,)
    axis.position = axis.lower + start - minimum
    result = dict(start=start, target=target, period=clock.ticks_add(0, -1) + 1, speed=speed,
                  valve_us=valve_us, samples=[], stop=None, error=None)
    travel = SampledPumpTravel(device, axis, delta, speed, clock, result["samples"])
    try:
        valve.write(valve_us)
        clock.sleep_ms(profile.settle)
        run_job(device, clock, enable_pump(board), 1200)
        run_job(device, clock, travel.run(), timeout_ms)
    except (ValueError, OSError, KeyboardInterrupt) as exc:
        result["error"] = str(exc) or "INTERRUPTED"
    finally:
        stop = BoardStop(board, clock.ticks_ms(), clock.ticks_diff)
        while stop.job:
            stop.advance(clock.ticks_ms())
            clock.sleep_ms(1)
        result["stop"] = dict(confirmation=stop.confirmation, counts=stop.counts, error=stop.error)
    if result["error"] is None and (
        stop.confirmation != "CONFIRMED" or stop.error is not None
        or stop.counts != (target,) + before[1:]
    ):
        result["error"] = stop.error or "STOP_READBACK_MISMATCH"
    return result


def capture_on_pico(settings):
    import time
    import machine

    require(read_mode() == "field", "INVALID_STATE")
    config = read_json("hardware")
    profile = Profile(config, "field")
    uarts = open_uarts(machine, config["boards"])
    valve = Valve(machine)
    try:
        board = Controller("B2", Exchange(uarts["B2"], time.ticks_diff), profile.boards["B2"]["address"], 5)
        return capture_stroke(profile, board, valve, time, *settings)
    finally:
        valve.close()
        for uart in uarts.values():
            uart.deinit()


def run_capture(args, source, output):
    import json
    from contextlib import ExitStack
    from mpremote.transport_serial import SerialTransport
    from file_manager import reboot
    from ownership import instances, mutex

    ports = (args.management.upper(), args.business.upper())
    observed = instances()
    keys = {port: observed[port] for port in ports}
    if len(set(keys.values())) != 2:
        raise ValueError("Separate Pico management and business ports required")
    settings = (args.start, args.minimum, args.maximum, args.delta, args.speed, args.timeout_ms, args.valve_us)
    with ExitStack() as stack:
        for key in sorted(keys.values()):
            stack.enter_context(mutex(key))
        rebound = instances()
        if any(rebound.get(port) != key for port, key in keys.items()):
            raise OSError("Port binding changed")
        link = SerialTransport(ports[0], wait=0)
        stack.callback(link.close)
        link.enter_raw_repl(soft_reset=False)
        identified = False
        try:
            serial = link.eval("__import__('binascii').hexlify(__import__('machine').unique_id()).decode().upper()")
            if serial != args.serial_number.upper():
                raise ValueError("Pico serial number mismatch")
            identified = True
            link.exec("capture_module = {'__name__': 'pump_speed_capture'}\nexec(%r, capture_module)" % source)
            command = "import json\nprint(json.dumps(capture_module['capture_on_pico'](%r)))" % (settings,)
            link.exec_raw_no_follow(command)
            try:
                captured, error = link.follow(args.timeout_ms / 1000 + 75)
            except KeyboardInterrupt:
                link.serial.write(b"\x03")
                captured, error = link.follow(5)
            if error:
                raise RuntimeError(error.decode())
            evidence = json.loads(captured)
            json.dump([evidence], output, indent=2)
            output.write("\n")
            output.flush()
            return evidence
        finally:
            if link.in_raw_repl:
                if identified:
                    reboot(link)
                else:
                    link.exit_raw_repl()


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="在 Pico 上采样一段 B2 电机 0 的有限行程")
    for name in ("management", "business", "serial-number"):
        parser.add_argument("--" + name, required=True)
    for name in ("start", "minimum", "maximum", "delta", "speed", "timeout-ms", "valve-us"):
        parser.add_argument("--" + name, type=int, required=True)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    source = Path(__file__).read_text(encoding="utf-8")
    with args.output.open("x", encoding="utf-8") as output:
        evidence = run_capture(args, source, output)
    if evidence["error"] is not None:
        raise SystemExit(evidence["error"])

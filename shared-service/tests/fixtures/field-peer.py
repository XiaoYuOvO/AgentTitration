import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3] / "firmware"
sys.path[:0] = [str(ROOT), str(ROOT / "tools")]
from sampling import Client, handover, prepare_empty_syringe
from stdio_peer import run
from runtime import simulate
from devices.simulator import MemoryUart, MemoryValve
from unittest.mock import patch
from contextlib import ExitStack
from types import SimpleNamespace
from main import main as boot


class LocalLink:
    def __init__(self, session):
        self.session = session
        self.pending = b""

    @staticmethod
    def now():
        return time.monotonic_ns() // 1000000

    def write(self, data):
        self.pending += self.session.receive(data.rstrip(), self.now())

    def readline(self):
        while not self.pending:
            self.pending = self.session.poll(self.now())
            time.sleep(0.001)
        first, _, self.pending = self.pending.partition(b"\n")
        return first + b"\n"


def cold_field(config, elapsed):
    uarts = {"B1": MemoryUart(4), "B2": MemoryUart(5)}
    with ExitStack() as stack:
        stack.enter_context(patch.dict(sys.modules, machine=SimpleNamespace()))
        stack.enter_context(
            patch(
                "devices.configuration.read_json",
                side_effect=lambda n: config
                if n == "hardware"
                else {"mode": "field", "schema_version": 1},
            )
        )
        stack.enter_context(patch("devices.physical.open_uarts", return_value=uarts))
        stack.enter_context(patch("devices.physical.Valve", return_value=MemoryValve()))
        stack.enter_context(patch("time.ticks_diff", elapsed, create=True))
        serve = stack.enter_context(patch("runtime.serve"))
        for uart in uarts.values():
            uart.deinit = lambda: None
        boot()
        session = serve.call_args.args[1]
    return session


def expanded_service_fixture(config, elapsed):
    config["simulation"]["axes"]["RACK"] = [-1000000, 1000000, 1000000, 10000, 0]
    session = simulate(config, elapsed)
    # The multi-resource service regression predates the syringe-only field profile.
    session.device.profile.identity = "at-field.1"
    client = Client(LocalLink(session))
    client.sync()
    for board in ("B1", "B2"):
        client.query("ENABLE", board)
    for axis in session.device.profile.axes:
        client.query("REF", axis + ",0,1")
    client.query("ARM", str(session.device.version) + ",1")
    client.query("VALVE", "1500,1,1")
    client.query("DISARM", str(session.device.version))
    return session, client


def install_reference_loss_fixture(session):
    receive = session.receive

    def receive_test_message(line, now):
        if line == b"TEST_DROP_SYRINGE_REFERENCE":
            session.device.profile.axes["SYRINGE"].reset_reference(now)
            return b""
        return receive(line, now)

    session.receive = receive_test_message


def main():
    snapshot = json.loads(sys.stdin.buffer.readline())
    scenario = sys.argv[1]
    config = json.loads((ROOT / "config/hardware.json").read_text())
    elapsed = lambda now, start: now - start
    outlet = snapshot["actions"]["standalone_clean"]["dispense_us"]
    if scenario.startswith("calibration-"):
        session = cold_field(config, elapsed)
        if scenario == "calibration-rejected":
            session.registry.commands["PMOVE"].pattern = "tsuuuu"
        if scenario == "calibration-profile":
            install_reference_loss_fixture(session)
        if scenario in ("calibration-hold", "calibration-expired", "calibration-interrupted"):
            device = session.device
            uart = device.boards["B2"].link.uart
            status = uart.handlers["ALLRunStatus"]
            uart.handlers["ALLRunStatus"] = lambda axis, args: (
                uart.values(uart.states) if uart.moving and device.armed else status(axis, args)
            )
            if scenario == "calibration-expired":
                device.find = lambda number: None
        print("null", flush=True)
        run(session)
        return
    if scenario in ("cold", "clean", "clean-drop", "clean-drift", "add", "add-drop", "dropwise", "dropwise-pause"):
        session = cold_field(config, elapsed)
        client = Client(LocalLink(session))
        prepare_empty_syringe(client, snapshot, "host-fixture", outlet, scenario != "cold")
    else:
        session, client = expanded_service_fixture(config, elapsed)
    print(json.dumps(handover(client, snapshot, "host-fixture", outlet)), flush=True)
    if scenario == "clean-drift":
        session.device.boards["B1"].link.uart.counts[1] += 1
    session.disconnect(LocalLink.now())
    run(session)


if __name__ == "__main__":
    main()

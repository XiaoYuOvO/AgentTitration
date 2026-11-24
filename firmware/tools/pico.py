import argparse
from contextlib import contextmanager
import json
from pathlib import Path
import time

import serial
from mpremote.transport import TransportError
from mpremote.transport_serial import SerialTransport

from board_query import BAUD_RATES, PINS, QUERIES, query_frame, verify_loopback
from boot_check import verify_running
from install_image import BoardFiles, Images, InstallTransaction, package_files, verify_files
from backup import backup_board, verify_backup
from ram_probe import run_probe
from windows_device import canonical_id, connected_ports, device_lock, verify_binding


INSPECT = """
import os, sys, json
def _at_inspect():
    files = sorted(os.listdir('/'))
    meta = {}
    for path, fields in (('/config/hardware.json', ('schema_version', 'profile_version')),
                         ('/manifest.json', ('firmware_version', 'at1_version'))):
        try:
            with open(path) as f:
                doc = json.load(f)
        except OSError as e:
            if e.args[0] == 2:
                continue
            raise
        meta[path] = {k: doc[k] for k in fields if k in doc}
    print(json.dumps({'implementation': sys.implementation.name,
                      'version': list(sys.implementation.version[:3]), 'platform': sys.platform,
                      'machine': os.uname().machine, 'files': files, 'metadata': meta}))
_at_inspect()
"""


@contextmanager
def raw_repl(port, instance):
    verify_binding(port, instance)
    with serial.Serial(port, 115200, timeout=1, exclusive=True) as signal:
        verify_binding(port, instance)
        signal.send_break(0.05)
    deadline = time.monotonic() + 18
    while True:
        board = None
        try:
            verify_binding(port, instance)
            board = SerialTransport(port.upper(), wait=0, exclusive=True)
            board.serial.timeout = board.serial.write_timeout = 1
            verify_binding(port, instance)
            board.enter_raw_repl(soft_reset=False)
            break
        except (ValueError, TransportError, serial.SerialException):
            if board is not None:
                board.close()
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.15)
        except BaseException:
            if board is not None:
                board.close()
            raise
    try:
        board.serial.timeout = board.serial.write_timeout = 5
        yield board
    finally:
        try:
            if board.in_raw_repl:
                board.exit_raw_repl()
        finally:
            board.close()


def inspect_board(board):
    output, errors = board.exec_raw(INSPECT, timeout=5)
    if errors:
        raise RuntimeError(errors.decode())
    identity = json.loads(output)
    identity["target_runtime"] = (identity["implementation"] == "micropython" and
                                  identity["version"] == [1, 24, 1] and identity["platform"] == "rp2" and
                                  identity["machine"] == "Raspberry Pi Pico with RP2040")
    return identity


def sample_uart(board, source, controller, query, loopback=False, address=1, baud_rate=115200, axis=None):
    call = "sample(%r, %r, %r, %r, %r, %r)" % (controller, query, loopback, address, baud_rate, axis)
    program = source + "\nimport json\nprint(json.dumps(" + call + "))"
    output, errors = board.exec_raw("exec(%r, {})" % program, timeout=6)
    if errors:
        raise RuntimeError(errors.decode())
    return json.loads(output)


def operate(args):
    if args.action == "board-query":
        query_frame(args.query, args.address, args.axis, args.controller)
    instance = canonical_id(args.instance_id)
    verify_binding(args.port, instance)
    with device_lock(instance):
        if args.action in ("field-prepare", "field-handover"):
            from field_handover import operate_field
            return operate_field(args, instance)
        if args.action == "bench-axis":
            from bench_axis import run_axis
            return run_axis(args.port, instance, args.resource, args.steps, args.stop)
        if args.action == "replay-home":
            from replay_home import run_home
            return run_home(args.port, instance)
        if args.action == "status":
            return verify_running(instance, "at-diag.1")
        with raw_repl(args.port, instance) as board:
            result = inspect_board(board)
            result.update(port=args.port.upper(), instance_id=instance)
            if args.action == "inspect":
                return result
            if args.action == "backup":
                return backup_board(board, result, args.destination)
            if not result["target_runtime"]:
                raise ValueError("需要 RP2040 Pico 和 MicroPython 1.24.1。")
            if args.action in ("field-start", "replay-start"):
                from field import start_field
                return start_field(board, args.package, instance, args.action == "replay-start", args.profile)
            if args.action == "field-axis":
                from field import run_maintenance
                return run_maintenance(board, args, instance)
            if args.action == "replay-check":
                from field import check_replay
                return check_replay(board, args.package)
            if args.action in ("bench-start", "bench-end"):
                from bench import restore_diagnostic, start_bench
                if args.action == "bench-start":
                    start_bench(board, args.package)
                    return dict(result, firmware_version="at-bench.1", hardware_verified=False)
                restore_diagnostic(board, args.package)
                return dict(result, firmware_version="at-diag.1")
            if args.action in ("board-query", "uart-loopback"):
                source = Path(__file__).with_name("board_query.py").read_text(encoding="utf8")
                if args.action == "board-query":
                    result["uart_observation"] = sample_uart(
                        board, source, args.controller, args.query,
                        address=args.address, baud_rate=args.baud_rate, axis=args.axis)
                    return result
                captures = []
                for controller in PINS:
                    for query in ("status", "counter"):
                        record = sample_uart(board, source, controller, query, loopback=True)
                        verify_loopback(controller, query, record)
                        captures.append(record)
                result["rp2040_internal_loopback"] = captures
                return result
            if args.action == "ram-test":
                result.update(run_probe(board))
                return result
            fs = BoardFiles(board)
            if args.action == "verify-device":
                manifest, files = package_files(args.package)
                verify_files(fs, files)
            else:
                images = Images(args.package, args.backup, result)
                InstallTransaction(fs, images, rollback=args.action == "rollback").apply()
                manifest = images.manifest
            evidence = {"instance_id": instance, "port": args.port, "action": args.action, "files_verified": True,
                        "package_commit": manifest["git_commit"], "restart_pending": True}
            if args.action == "rollback" or not args.reset:
                return evidence
            board.exec_raw_no_follow("import machine, time; time.sleep_ms(200); machine.reset()")
            board.in_raw_repl = False
        time.sleep(0.4)
        evidence["startup"] = verify_running(instance, manifest["firmware_version"], fresh=True)
        evidence["restart_pending"] = False
        return evidence


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("list")
    verify = commands.add_parser("verify-backup")
    verify.add_argument("path")
    for name in ("inspect", "ram-test", "board-query", "uart-loopback", "backup", "deploy", "rollback", "status", "verify-device", "bench-start", "bench-end", "bench-axis", "field-start", "replay-start", "field-axis", "replay-check", "replay-home", "field-prepare", "field-handover"):
        operation = commands.add_parser(name)
        operation.add_argument("--port", required=True)
        operation.add_argument("--instance-id", required=True)
        if name == "field-prepare":
            operation.add_argument("--profile", required=True)
            operation.add_argument("--positions", required=True)
            operation.add_argument("--outlet-us", type=int)
            operation.add_argument("--authorize-once", required=True, action="store_true")
        if name == "field-handover":
            operation.add_argument("--snapshot", required=True)
            operation.add_argument("--operator", required=True)
            operation.add_argument("--outlet-us", type=int, required=True)
            operation.add_argument("--confirm-empty", required=True, action="store_true")
            operation.add_argument("--output", required=True)
        if name == "bench-axis":
            operation.add_argument("--resource", required=True, choices=("X", "Y", "Z", "SYRINGE", "WATER", "UV", "CAMERA", "RACK"))
            operation.add_argument("--steps", required=True, type=int)
            operation.add_argument("--stop", action="store_true")
        if name in ("field-start", "replay-start"):
            operation.add_argument("--profile")
        if name == "field-axis":
            operation.add_argument("--permit", required=True)
            operation.add_argument("--controller", required=True, choices=PINS)
            operation.add_argument("--axis", type=int, required=True, choices=range(4))
            operation.add_argument("--steps", type=int, required=True)
            operation.add_argument("--speed", type=int, required=True)
            operation.add_argument("--timeout-ms", type=int, required=True)
            mode = operation.add_mutually_exclusive_group(required=True)
            mode.add_argument("--authorize-once", action="store_true")
            mode.add_argument("--replay", action="store_true")
        if name in ("deploy", "rollback", "verify-device", "bench-start", "bench-end", "field-start", "replay-start", "field-axis", "replay-check"):
            operation.add_argument("--package", required=True)
        if name in ("deploy", "rollback"):
            operation.add_argument("--backup", required=True)
        if name in ("deploy", "verify-device"):
            operation.add_argument("--reset", action="store_true", required=name == "verify-device")
        if name == "board-query":
            operation.add_argument("--controller", required=True, choices=PINS)
            operation.add_argument("--query", required=True, choices=QUERIES)
            operation.add_argument("--axis", type=int, choices=range(5))
            operation.add_argument("--address", type=int, default=1)
            operation.add_argument("--baud-rate", type=int, choices=BAUD_RATES, default=115200)
        if name == "backup":
            operation.add_argument("--destination", required=True)
    args = parser.parse_args()
    if args.action == "list":
        result = connected_ports()
    elif args.action == "verify-backup":
        result = verify_backup(args.path)
    else:
        result = operate(args)
    print(json.dumps(result, indent=2, ensure_ascii=False))

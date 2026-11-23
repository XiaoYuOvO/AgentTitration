import argparse
from contextlib import contextmanager
import json

from mpremote.transport_serial import SerialTransport
from backup import backup_board, verify_backup
from ram_probe import run_probe
from windows_device import connected_ports, device_lock, verify_binding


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
def maintenance(port, instance):
    verify_binding(port, instance)
    with device_lock(instance):
        verify_binding(port, instance)
        board = SerialTransport(port.upper(), wait=0, exclusive=True)
        try:
            board.serial.timeout = board.serial.write_timeout = 5
            verify_binding(port, instance)
            board.enter_raw_repl(soft_reset=False)
            try:
                yield board
            finally:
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("list")
    verify = commands.add_parser("verify-backup")
    verify.add_argument("path")
    for name in ("inspect", "ram-test", "backup"):
        operation = commands.add_parser(name)
        operation.add_argument("--port", required=True)
        operation.add_argument("--instance-id", required=True)
        if name == "backup":
            operation.add_argument("--destination", required=True)
    args = parser.parse_args()
    if args.action == "list":
        result = connected_ports()
    elif args.action == "verify-backup":
        result = verify_backup(args.path)
    else:
        with maintenance(args.port, args.instance_id) as board:
            result = inspect_board(board)
            result.update(port=args.port.upper(), instance_id=args.instance_id)
            if args.action == "ram-test":
                if not result["target_runtime"]:
                    raise ValueError("裸板验收需要 RP2040 Pico 和 MicroPython 1.24.1。")
                result.update(run_probe(board))
            elif args.action == "backup":
                result = backup_board(board, result, args.destination)
    print(json.dumps(result, indent=2, ensure_ascii=False))

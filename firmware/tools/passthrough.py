import argparse
import sys
from pathlib import Path

from ownership import business_port

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from devices.board import checksum, valid_packet


def request(board, command):
    data = command.encode("ascii")
    if not data.startswith(b"#"):
        data = b"#" + data + b"*"
        data += checksum(data)
    if not valid_packet(data):
        raise ValueError("Invalid manufacturer frame or checksum")
    return board.encode() + b":" + data + b"\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Send one board command in passthrough mode")
    parser.add_argument("--port", required=True)
    parser.add_argument("board", choices=("B1", "B2"))
    parser.add_argument("command", help="ALLPulse,1,0 or a complete checksummed frame")
    args = parser.parse_args()
    data = request(args.board, args.command)
    with business_port(args.port, timeout=2, write_timeout=2) as (port, _):
        port.write(data)
        reply = port.readline()
        if not reply.endswith(b"\r\n"):
            raise TimeoutError("No complete reply")
        sys.stdout.buffer.write(reply)
        if not reply.startswith(args.board.encode() + b":"):
            sys.exit(1)

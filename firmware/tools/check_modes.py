import argparse
import binascii
import json
import secrets
import time
from concurrent.futures import ThreadPoolExecutor

import serial
from serial.tools import list_ports
from file_manager import filesystem, select_mode, publish, reboot


def matching_port(serial_number, business):
    matches = [
        p.device
        for p in list_ports.comports()
        if p.serial_number == serial_number
        and (bool(p.location and p.location.endswith(".2")) == business)
    ]
    if len(matches) != 1:
        raise OSError("Cannot resolve the two Pico interfaces")
    return matches[0]


def wait_port(serial_number, business):
    deadline = time.monotonic() + 8
    while True:
        try:
            return matching_port(serial_number, business)
        except OSError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.15)


def packet(number, op, args):
    payload = ("AT1|Q|%d|%s|%s" % (number, op, args)).encode()
    return payload + ("*%04X\n" % binascii.crc_hqx(payload, 65535)).encode()


def send_line(port, request):
    port.write(request)
    raw = port.readline()
    body, crc = raw.rstrip(b"\r\n").rsplit(b"*", 1)
    if crc != ("%04X" % binascii.crc_hqx(body, 65535)).encode():
        raise ValueError("Unexpected CRC")
    return body.decode().split("|")


def check(serial_number):
    results = []
    with filesystem(wait_port(serial_number, False)) as device:
        publish(device, "config/runtime.json", b"{")
        reboot(device)
    time.sleep(1.2)
    with serial.Serial(
        wait_port(serial_number, True), 115200, timeout=0.4, write_timeout=0.4
    ) as data:
        try:
            data.write(packet(0, "SYNC", "0" * 32))
        except serial.SerialTimeoutException:
            pass
        assert not data.readline()
    results.append({"invalid_config": "management accessible, no AT1 reply"})
    for mode in ("field", "passthrough", "simulation"):
        admin = wait_port(serial_number, False)
        with filesystem(admin) as device:
            select_mode(device, mode)
        time.sleep(1.2)
        port = wait_port(serial_number, True)
        with serial.Serial(port, 115200, timeout=3, write_timeout=15) as data:
            if mode == "passthrough":
                data.write(b"X:#ALLPulse,1,0*E8\n")
                assert data.readline() == b"ERR:BOARD_PREFIX\r\n"
                # With neither board connected these queries time out independently.
                for name in (b"B1", b"B2"):
                    data.write(name + b":#ALLPulse,1,0*E8\n")
                    assert data.readline() == b"ERR:BOARD_TIMEOUT\r\n"
            else:
                challenge = secrets.token_hex(16)
                parts = send_line(data, packet(0, "SYNC", challenge))
                expected = "at-field.1" if mode == "field" else "at-replay.1"
                assert parts[:4] == ["AT1", "R", "0", "OK"] and parts[4].split(",")[3:5] == [
                    challenge,
                    expected,
                ], parts
                if mode == "field":
                    data.write(packet(1, "PROBE", "B2,500"))
                    assert data.readline().startswith(b"AT1|A|1|")
                    assert b"BOARD_TIMEOUT" in data.readline()
                else:
                    count = 200
                    requests = b"".join(packet(i, "PING", "-") for i in range(1, count + 1))
                    with ThreadPoolExecutor(max_workers=1) as writes:
                        sent = writes.submit(data.write, requests)
                        time.sleep(0.4)
                        for i in range(1, count + 1):
                            for kind in ("A", "R"):
                                body, crc = data.readline().rstrip().rsplit(b"*", 1)
                                assert body.startswith(("AT1|%s|%d|" % (kind, i)).encode()), body
                                assert int(crc, 16) == binascii.crc_hqx(body, 65535)
                        assert sent.result() == len(requests)
                    results.append({"backpressure_ping": count, "verified_frames": 2 * count})
        results.append({"mode": mode, "management": admin, "data": port})
    for _ in range(20):
        with serial.Serial(port, 115200, timeout=2, write_timeout=2) as data:
            assert send_line(data, packet(1, "PING", "-"))[4].startswith("NEED_SYNC,")
            challenge = secrets.token_hex(16)
            sync = send_line(data, packet(0, "SYNC", challenge))
            assert sync[3] == "OK" and sync[4].split(",")[3] == challenge
    results.append({"immediate_reopen": 20})
    from sampling import Client

    with serial.Serial(port, 115200, timeout=0.5, write_timeout=2) as data:
        client = Client(data)
        client.sync()
        for _ in range(8):
            time.sleep(0.5)
            assert client.query("PING", "-")[:3] == ["NONE", "N", "SW"]
    results.append({"heartbeat_windows_ms": 4000, "pings": 8})
    with filesystem(wait_port(serial_number, False)) as device:
        device.exec(ONBOARD_CHECK)
        results.append(
            dict(
                zip(
                    (
                        "free_heap",
                        "free_with_longest_request_and_reply",
                        "bridge_B1",
                        "bridge_B2",
                        "lost_run_stop",
                    ),
                    device.eval("observations"),
                )
            )
        )
        reboot(device)
    return results


ONBOARD_CHECK = """import gc,time
from runtime import simulate,buses
from devices.configuration import read_json
from devices.simulator import MemoryUart
from transport.bridge import BoardBridge
from at1.wire import encode
app=simulate(read_json('hardware'),time.ticks_diff)
sync=app.receive(encode('Q',0,'SYNC','0'*32).rstrip(),0)
gc.collect()
free=gc.mem_free()
frame=encode('Q',1,'UNKNOWN','X'*1002).rstrip()
reply=app.receive(frame,1)
largest=encode('R',1,'OK','x'*(1024-len(encode('R',1,'OK',''))))
assert len(largest)==1024
loaded=gc.mem_free()
bus=BoardBridge(buses({'B1':MemoryUart(4),'B2':MemoryUart(5)},time.ticks_diff))
rows=[]
for name in (b'B1',b'B2'):
    assert bus.receive(name+b':#ALLPulse,1,0*E8',0)==b''
    raw=bus.poll(1)
    assert raw.startswith(name+b':#ALLPulse,1,0*') and raw.endswith(b'\\r\\n')
    rows.append(raw.decode().strip())
from devices.board import command
uart=MemoryUart(5)
uart.states[0]=1
bridge=BoardBridge(buses({'B2':uart},time.ticks_diff))
run=command("RUN",1,0,40,60)
assert bridge.receive(b'B2:'+run,0)==b''
uart.reply=b''
bridge.disconnect(1)
assert bridge.receive(b'B2:'+command("STOP",1,0),2)==b''
assert bridge.poll(3).startswith(b'B2:#STOP,1,0*OK')
assert uart.states[0]==0 and uart.counts[0]==20
observations=(free,loaded,rows[0],rows[1],uart.counts[0])
"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Unconnected Pico mode switching acceptance")
    parser.add_argument("--serial-number", required=True)
    print(json.dumps(check(parser.parse_args().serial_number), indent=2))

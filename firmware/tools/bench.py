from pathlib import Path

from install_image import BoardFiles, package_files, verify_files


def start_bench(board, package):
    manifest, files = package_files(package)
    if manifest["firmware_version"] != "at-diag.1":
        raise ValueError("需要已验证的 at-diag.1 诊断包。")
    verify_files(BoardFiles(board), files)
    root = Path(__file__).resolve().parents[1]
    modules = ("drivers/bench_boards.py", "app/bench_motion.py", "app/execution_session.py", "app/bench_session.py", "drivers/host_transport.py")
    for path in modules:
        source = (root / path).read_text(encoding="utf8")
        lines = [line for line in source.splitlines() if not line.startswith(("from app.bench_motion import ", "from app.execution_session import ", "from drivers.bench_boards import "))]
        _, error = board.exec_raw("\n".join(lines) + "\nimport gc\ngc.collect()")
        if error:
            raise RuntimeError(error.decode())
    source = """
import machine, time
from protocol.framing import FrameDecoder, encode_frame
session = BenchSession(time.ticks_diff)
link = UsbLink(machine.USBDevice(), FrameDecoder(session.frame_limit), session, encode_frame)
"""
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
    link.restore_repl()
""")
    board.in_raw_repl = False


def restore_diagnostic(board, package):
    manifest, files = package_files(package)
    if manifest["firmware_version"] != "at-diag.1":
        raise ValueError("需要已验证的 at-diag.1 诊断包。")
    verify_files(BoardFiles(board), files)
    board.exec_raw_no_follow("import time; from app.runtime import run; time.sleep_ms(350); run()")
    board.in_raw_repl = False

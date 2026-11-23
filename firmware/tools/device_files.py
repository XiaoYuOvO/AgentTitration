import json


FINGERPRINT = """
import os, hashlib, binascii, json
def fingerprint(path, rows):
    for name, kind, *rest in os.ilistdir(path):
        full = path.rstrip('/') + '/' + name
        if kind == 0x4000:
            rows[full] = None
            fingerprint(full, rows)
        elif kind == 0x8000:
            h = hashlib.sha256()
            with open(full, 'rb') as f:
                while True:
                    chunk = f.read(512)
                    if not chunk:
                        break
                    h.update(chunk)
            rows[full] = binascii.hexlify(h.digest()).decode()
        else:
            raise ValueError(full)
rows = {}
fingerprint('/', rows)
print(json.dumps(rows))
"""


def fingerprint(board):
    output, errors = board.exec_raw("exec(%r, {})" % FINGERPRINT, timeout=5)
    if errors:
        raise RuntimeError(errors.decode())
    return json.loads(output)


def copy_file(board, path, target):
    board.exec("_at_file = open(%r, 'rb')" % path)
    try:
        while True:
            chunk = board.eval("_at_file.read(1024)")
            if not isinstance(chunk, bytes):
                raise ValueError("板端未返回字节。")
            if not chunk:
                break
            target.write(chunk)
    finally:
        board.exec("_at_file.close(); del _at_file")
